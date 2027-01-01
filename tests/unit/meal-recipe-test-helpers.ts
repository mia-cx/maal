/**
 * What the `meal-recipe-*-d1` tests share: a household of two members in D1, and devices that sync
 * with it. Importing this file gives every test a fresh database and closes its devices afterwards.
 *
 * A test file imports `fake-indexeddb/auto` first, because Dexie looks for IndexedDB as it loads.
 */
import Dexie from 'dexie';
import type { Miniflare } from 'miniflare';
import { uuidv7 } from 'uuidv7';
import { afterEach, beforeEach, expect } from 'vitest';

import { openMaalDatabase, type MaalDatabase } from '$lib/client/local/database.js';
import { listHouseholdMeals, type MealCommandContext } from '$lib/client/meals/index.js';
import {
	commitImportedRecipeCandidate,
	updateRecipeFromEditor
} from '$lib/client/recipes/index.js';
import {
	createHouseholdSyncCoordinator,
	createUserSyncCoordinator,
	type HouseholdSyncTransport,
	type UserSyncTransport
} from '$lib/client/sync/index.js';
import { CURRENT_SCHEMA_VERSION } from '$lib/domain/contracts/versions.js';
import { MEAL_CONFLICT_GROUPS } from '$lib/domain/meals/schema.js';
import { candidateFromToolRecipe } from '$lib/server/mcp/builders.js';
import {
	D1HouseholdSyncRepository,
	D1UserSyncRepository,
	backfillHouseholdSync,
	backfillUserSync,
	bootstrapHouseholdSync,
	bootstrapUserSync,
	pullHouseholdSync,
	pullUserSync,
	pushHouseholdSync,
	pushUserSync
} from '$lib/server/sync/index.js';
import {
	ServerSyncBootstrapRequired,
	ServerSyncMalformedRequest
} from '$lib/server/sync/errors.js';
import { SyncBootstrapRequired, SyncTransportError } from '$lib/sync/contracts.js';

import { applyD1Migration, readD1MigrationFiles } from './d1-test-migrations.js';
import { createMcpTestDatabase } from './mcp-test-helpers.js';

const householdId = 'org_family';
const alice = { userId: 'user_alice', profileId: 'profile_alice', slot: 'slot_alice' };
const bob = { userId: 'user_bob', profileId: 'profile_bob', slot: 'slot_bob' };
const joinedAt = '2026-08-20T12:00:00.000Z';
const permissions = ['meals:read', 'meals:write', 'recipes:read', 'recipes:write'] as const;

let miniflare: Miniflare;
let d1: D1Database;
const devices: MaalDatabase[] = [];

beforeEach(async () => {
	({ miniflare, database: d1 } = await createMcpTestDatabase());
	await d1
		.prepare('INSERT INTO users (workos_user_id) VALUES (?), (?)')
		.bind(alice.userId, bob.userId)
		.run();
	await d1
		.prepare('INSERT INTO households (household_id, created_by_user_id) VALUES (?, ?)')
		.bind(householdId, alice.userId)
		.run();
	for (const member of [alice, bob]) {
		await d1
			.prepare(
				`INSERT INTO household_memberships
				 (membership_id, household_id, workos_user_id, role_slug, permissions, status,
				  workos_created_at, last_verified_at)
				 VALUES (?, ?, ?, 'member', ?, 'active', ?, ?)`
			)
			.bind(
				`membership_${member.userId}`,
				householdId,
				member.userId,
				JSON.stringify(permissions),
				joinedAt,
				joinedAt
			)
			.run();
	}
});

afterEach(async () => {
	for (const device of devices.splice(0)) {
		device.close();
		await Dexie.delete(device.name);
	}
	await miniflare.dispose();
});

const environment = {
	isOnline: () => true,
	isVisible: () => true,
	isSaveDataEnabled: () => false,
	on: () => () => undefined
};

/** Handles a request with changes as the endpoint does: it refuses a big or malformed one as a whole. */
const overHttp =
	<Request, Response>(handle: (request: Request) => Promise<Response>) =>
	async (_slot: string, request: Request): Promise<Response> => {
		const refuse = (code: string) =>
			new SyncTransportError({ code, message: 'Refused.', retryable: false });
		if (new TextEncoder().encode(JSON.stringify(request)).byteLength > 1024 * 1024) {
			throw refuse('body_too_large');
		}
		try {
			return await handle(request);
		} catch (error) {
			throw error instanceof ServerSyncMalformedRequest ? refuse(error.code) : error;
		}
	};

/**
 * One member's device, signed in and paid, whose user and household coordinators talk to the real
 * D1 services through `database`. Pass another member's `shared` database to sign this member in
 * on the same device.
 */
const openDevice = async (
	member: typeof alice,
	shared?: MaalDatabase,
	database: D1Database = d1
) => {
	const local = shared ?? (await openMaalDatabase(`meal-recipe-sync-${crypto.randomUUID()}`));
	if (!shared) devices.push(local);
	await local.profiles.put({
		profileId: member.profileId,
		workosUserId: member.userId,
		displayName: member.userId,
		email: null,
		profilePictureUrl: null,
		locale: 'en-US',
		timezone: null,
		pinSalt: null,
		pinVerifier: null,
		lockPolicy: 'none',
		lastUsedAt: joinedAt,
		authState: 'authenticated'
	});
	await local.uiState.put({ key: 'activeProfileId', value: member.profileId });
	await local.authSlots.put({
		authSlotId: member.slot,
		profileId: member.profileId,
		workosUserId: member.userId,
		sessionState: 'authenticated',
		lastRefreshedAt: joinedAt,
		lastVerifiedAt: joinedAt,
		nextRetryAt: null,
		retryCount: 0
	});
	await local.memberships.put({
		membershipId: `membership_${member.userId}`,
		householdId,
		workosUserId: member.userId,
		roleSlug: 'member',
		permissions: [...permissions],
		status: 'active',
		directoryManaged: false,
		workosCreatedAt: joinedAt,
		lastVerifiedAt: joinedAt,
		updatedAt: joinedAt,
		source: 'workos',
		detachedAt: null,
		denialCode: null
	});
	await local.billingCapabilities.put({
		householdId,
		state: 'enabled',
		stripeStatus: 'active',
		subscriberUserId: alice.userId,
		stripePriceId: 'price_test',
		currentPeriodEnd: '2099-01-01T00:00:00.000Z',
		interruptionStartedAt: null,
		graceUntil: null,
		validUntil: '2099-01-01T00:00:00.000Z',
		cancelAtPeriodEnd: false,
		stale: false,
		source: 'stripe-d1'
	});
	/** Over HTTP, the device gets its own error for a cursor that is too old. */
	const answering = async <Page>(pull: Promise<Page>): Promise<Page> => {
		try {
			return await pull;
		} catch (error) {
			if (error instanceof ServerSyncBootstrapRequired) throw new SyncBootstrapRequired(error);
			throw error;
		}
	};
	const users = new D1UserSyncRepository(database);
	const userTransport: UserSyncTransport = {
		pull: async (_slot, request) => answering(pullUserSync(users, member.userId, request)),
		push: overHttp((request) => pushUserSync(users, member.userId, request)),
		bootstrap: async (_slot, request) => bootstrapUserSync(users, member.userId, request),
		backfill: overHttp((request) => backfillUserSync(users, member.userId, request))
	};
	const households = new D1HouseholdSyncRepository(database);
	/** The household’s pulled pages, and whether the answer to the next push gets lost. */
	const traffic = { pages: 0, losesAnswer: false };
	const householdTransport: HouseholdSyncTransport = {
		pull: async (_slot, request) => {
			traffic.pages += 1;
			return answering(pullHouseholdSync(households, householdId, request));
		},
		push: overHttp(async (request) => {
			const answer = await pushHouseholdSync(households, householdId, member.userId, request);
			if (!traffic.losesAnswer) return answer;
			traffic.losesAnswer = false;
			throw new Error('The answer got lost.');
		}),
		bootstrap: async (_slot, request) => bootstrapHouseholdSync(households, householdId, request),
		backfill: overHttp((request) =>
			backfillHouseholdSync(households, householdId, member.userId, request)
		)
	};
	const userSync = createUserSyncCoordinator({
		database: local,
		authSlotId: member.slot,
		workosUserId: member.userId,
		transport: userTransport,
		capabilityResolver: async () => ({ enabled: true, stale: false, householdId }),
		environment
	});
	const householdSync = createHouseholdSyncCoordinator({
		database: local,
		authSlotId: member.slot,
		workosUserId: member.userId,
		householdId,
		transport: householdTransport,
		environment
	});
	const originDeviceId = (await local.meta.get('deviceId'))!.value as string;
	const context: MealCommandContext = {
		authSlotId: member.slot,
		householdId,
		reporterUserId: member.userId,
		originDeviceId
	};
	return {
		database: local,
		context,
		traffic,
		/** Syncs the household while the answer to its first push gets lost, and then tries again. */
		syncHouseholdLosingAnswer: async (meanwhile = async () => {}) => {
			traffic.losesAnswer = true;
			await householdSync.syncNow().catch(() => undefined);
			expect(traffic.losesAnswer).toBe(false);
			await meanwhile();
			await local.outbox
				.filter(({ status }) => status === 'pending')
				.modify({ nextAttemptAt: joinedAt });
			expect(await householdSync.syncNow()).toBe('complete');
		},
		recipeContext: (occurredAt?: `${string}Z`) => ({
			authSlotId: member.slot,
			ownerUserId: member.userId,
			originDeviceId,
			...(occurredAt ? { occurredAt } : {})
		}),
		syncUser: async () => {
			expect(await userSync.syncNow()).toBe('complete');
		},
		syncHousehold: async () => {
			expect(await householdSync.syncNow()).toBe('complete');
		},
		/** User sync first, as the app does, so a meal's recipe versions reach D1 before the meal. */
		sync: async () => {
			expect(await userSync.syncNow()).toBe('complete');
			expect(await householdSync.syncNow()).toBe('complete');
		}
	};
};

type Device = Awaited<ReturnType<typeof openDevice>>;

const saveRecipe = (device: Device, occurredAt?: `${string}Z`) =>
	commitImportedRecipeCandidate(
		device.database,
		device.recipeContext(occurredAt),
		candidateFromToolRecipe({
			title: 'Sunday soup',
			ingredients: ['800 g tomatoes'],
			instructions: ['Simmer for 20 minutes.']
		})
	);

const editRecipe = (device: Device, recipeId: string, title: string, occurredAt?: `${string}Z`) =>
	updateRecipeFromEditor(device.database, device.recipeContext(occurredAt), recipeId, {
		title,
		description: null,
		imageUrl: null,
		sourceUrl: null,
		sourceSiteName: null,
		sourceAuthorName: null,
		sourcePublisherName: null,
		sourceIsBasedOnUrl: null,
		prepTimeMinutes: null,
		cookTimeMinutes: 5,
		yield: 2,
		ingredients: [{ id: null, amount: '1', unit: 'kg', item: 'tomatoes' }],
		instructions: [{ id: null, position: 1, text: 'Simmer.' }]
	});

/** Runs what a migration does to the data again. Its schema changes are already in place. */
const rerunMigration = async (name: string) => {
	const migration = (await readD1MigrationFiles()).find((file) => file.name === name)!;
	const source = migration.source
		.split('--> statement-breakpoint')
		.filter((statement) => !/^\s*(ALTER TABLE|CREATE INDEX)/.test(statement))
		.join('--> statement-breakpoint');
	await applyD1Migration(d1, { name, source });
};

/** Pushes one check-in straight to the household sync service. */
const pushCheckIn = (actorUserId: string, checkIn: unknown, database: D1Database = d1) =>
	pushMeal(actorUserId, checkIn, ['response'], database, 'meal_check_in');

/** Pushes one meal mutation straight to the household sync service. */
const pushMeal = async (
	actorUserId: string,
	meal: unknown,
	groups: readonly string[] = MEAL_CONFLICT_GROUPS,
	database: D1Database = d1,
	entityKind: 'meal' | 'meal_check_in' | 'householdAppliance' = 'meal',
	occurredAt = new Date().toISOString() as `${string}Z`
) =>
	(
		await pushHouseholdSync(new D1HouseholdSyncRepository(database), householdId, actorUserId, {
			protocolVersion: 1,
			deviceId: uuidv7(),
			audience: { kind: 'household', id: householdId },
			baseCursor: null,
			mutations: [
				{
					schemaVersion: CURRENT_SCHEMA_VERSION,
					mutationId: uuidv7(),
					originDeviceId: uuidv7(),
					entityKind,
					entityId: (meal as { id: string }).id,
					conflictGroups: [...groups] as [string, ...string[]],
					operation: 'upsert',
					occurredAt,
					aggregate: meal
				}
			]
		})
	).receipts[0]!;

/**
 * D1 that runs `write` just before its next batch commits once `ready` holds, as when another request
 * lands then.
 */
const beforeNextBatch = (
	write: () => Promise<unknown>,
	ready: () => Promise<boolean> = async () => true
): D1Database => {
	let pending: (() => Promise<unknown>) | undefined = write;
	return new Proxy(d1, {
		get(target, key) {
			if (key === 'batch') {
				return async (statements: D1PreparedStatement[]) => {
					if (pending !== undefined && (await ready())) {
						const run = pending;
						pending = undefined;
						await run();
					}
					return target.batch(statements);
				};
			}
			const value = Reflect.get(target, key);
			return typeof value === 'function' ? value.bind(target) : value;
		}
	});
};

/**
 * D1 that runs `after` once its next batch commits and `ready` holds, as when its response is lost
 * or another request lands then.
 */
const afterNextBatch = (
	after: () => Promise<unknown>,
	ready: () => Promise<boolean> = async () => true
): D1Database => {
	let pending: (() => Promise<unknown>) | undefined = after;
	return new Proxy(d1, {
		get(target, key) {
			if (key === 'batch') {
				return async (statements: D1PreparedStatement[]) => {
					const result = await target.batch(statements);
					if (pending === undefined || !(await ready())) return result;
					const run = pending;
					pending = undefined;
					await run();
					return result;
				};
			}
			const value = Reflect.get(target, key);
			return typeof value === 'function' ? value.bind(target) : value;
		}
	});
};

const titles = async (database: MaalDatabase) =>
	new Map((await listHouseholdMeals(database, householdId)).map(({ id, title }) => [id, title]));

const storedVersionIds = async (recipeId: string) =>
	(
		await d1
			.prepare('SELECT id FROM recipe_versions WHERE recipe_id = ? ORDER BY effective_at')
			.bind(recipeId)
			.all<{ id: string }>()
	).results.map(({ id }) => id);

/** Pushes recipe versions straight to the owner's user sync service. */
const pushVersions = async (
	actorUserId: string,
	versions: readonly unknown[],
	database: D1Database = d1
) =>
	(
		await pushUserSync(new D1UserSyncRepository(database), actorUserId, {
			protocolVersion: 1,
			deviceId: uuidv7(),
			audience: { kind: 'user', id: actorUserId },
			baseCursor: null,
			mutations: versions.map((version) => ({
				schemaVersion: CURRENT_SCHEMA_VERSION,
				mutationId: uuidv7(),
				originDeviceId: uuidv7(),
				entityKind: 'recipeVersion' as const,
				entityId: (version as { id: string }).id,
				conflictGroups: ['row'] as [string],
				operation: 'upsert' as const,
				occurredAt: (version as { effectiveAt: `${string}Z` }).effectiveAt,
				aggregate: version
			}))
		})
	).receipts;

/** The household row a device holds, which an export needs. */
const familyKitchen = {
	householdId,
	name: 'Family kitchen',
	locale: 'en-US',
	timezone: null,
	weekStartsOn: 1,
	defaultPlannedYield: 4,
	preferredDinnerTime: '18:00',
	stalenessThresholdMinutes: 180,
	createdByUserId: alice.userId,
	deletionState: 'active',
	localOnly: false,
	schemaVersion: 1,
	revision: 1,
	createdAt: joinedAt,
	updatedAt: joinedAt,
	deletedAt: null,
	conflictClocks: {}
} as const;

export {
	afterNextBatch,
	alice,
	beforeNextBatch,
	bob,
	d1,
	editRecipe,
	familyKitchen,
	householdId,
	joinedAt,
	openDevice,
	permissions,
	pushCheckIn,
	pushMeal,
	pushVersions,
	rerunMigration,
	saveRecipe,
	storedVersionIds,
	titles
};
export type { Device };
