import 'fake-indexeddb/auto';

import Dexie from 'dexie';
import type { Miniflare } from 'miniflare';
import { uuidv7 } from 'uuidv7';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { openMaalDatabase, type MaalDatabase } from '$lib/client/local/database.js';
import {
	detachHouseholdSnapshot,
	forkDetachedHouseholdSnapshot
} from '$lib/client/local/households.js';
import { finalizeProfileSignOut, removeProfileFromDevice } from '$lib/client/local/profiles.js';
import type { OutboxRecord } from '$lib/client/local/records.js';
import {
	deleteMeal,
	listHouseholdMeals,
	planRecipeAsMeal,
	saveMealCheckIn,
	setMealStatus,
	updateMealHeader,
	type MealCommandContext
} from '$lib/client/meals/index.js';
import { exportRecoveryArchives } from '$lib/client/local/recovery-export.js';
import {
	bulkResolutions,
	commitPortableImport,
	decodePortableArchive,
	exportPortableArchive,
	planPortableImport
} from '$lib/client/portability/index.js';
import {
	commitImportedRecipeCandidate,
	permanentlyDeleteRecipe,
	updateRecipeFromEditor
} from '$lib/client/recipes/index.js';
import {
	createHouseholdSyncCoordinator,
	createUserSyncCoordinator,
	type HouseholdSyncTransport,
	type UserSyncTransport
} from '$lib/client/sync/index.js';
import { applyHouseholdBootstrap } from '$lib/client/sync/household-apply.js';
import { readUnseenRejections } from '$lib/client/sync/rejections.js';
import { upsertTaxonomyRecord } from '$lib/client/taxonomy/commands.js';
import { CURRENT_SCHEMA_VERSION } from '$lib/domain/contracts/versions.js';
import { copyRecipeIntoMeal, planRecipeFollowingMeal } from '$lib/domain/meals/recipe-following.js';
import { MEAL_CONFLICT_GROUPS } from '$lib/domain/meals/schema.js';
import type { RecipeAggregate } from '$lib/domain/recipes/schema.js';
import { newestContentVersion, recipeVersion } from '$lib/domain/recipes/versions.js';
import { discoverActiveHouseholds } from '$lib/server/auth-slots/discovery.js';
import { BillingRepository, purgeExpiredHouseholds } from '$lib/server/billing/index.js';
import { D1RemoteDomainPort } from '$lib/server/domain/remote-port.js';
import { readStoredMemberships } from '$lib/server/household-administration/memberships.js';
import { HouseholdAdministrationRepository } from '$lib/server/household-administration/repository.js';
import { candidateFromToolRecipe } from '$lib/server/mcp/builders.js';
import { MAAL_API_SCOPES, tools, type McpContext } from '$lib/server/mcp/index.js';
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
import { newMemberCatalogStatements } from '$lib/server/sync/catalog.js';
import { ServerSyncBootstrapRequired } from '$lib/server/sync/errors.js';
import { readRecipeVersions } from '$lib/server/sync/recipe-versions.js';
import { SyncBootstrapRequired } from '$lib/sync/contracts.js';

import { applyD1Migration, readD1MigrationFiles } from './d1-test-migrations.js';
import { MCP_TEST_DEVICE, createMcpTestDatabase } from './mcp-test-helpers.js';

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
	const users = new D1UserSyncRepository(database);
	const userTransport: UserSyncTransport = {
		pull: async (_slot, request) => pullUserSync(users, member.userId, request),
		push: async (_slot, request) => pushUserSync(users, member.userId, request),
		bootstrap: async (_slot, request) => bootstrapUserSync(users, member.userId, request),
		backfill: async (_slot, request) => backfillUserSync(users, member.userId, request)
	};
	const households = new D1HouseholdSyncRepository(database);
	/** The household’s pulled pages, and whether the answer to the next push gets lost. */
	const traffic = { pages: 0, losesAnswer: false };
	const householdTransport: HouseholdSyncTransport = {
		pull: async (_slot, request) => {
			traffic.pages += 1;
			try {
				return await pullHouseholdSync(households, householdId, request);
			} catch (error) {
				// Over HTTP, the device gets its own error for this.
				if (error instanceof ServerSyncBootstrapRequired) throw new SyncBootstrapRequired(error);
				throw error;
			}
		},
		push: async (_slot, request) => {
			const answer = await pushHouseholdSync(households, householdId, member.userId, request);
			if (!traffic.losesAnswer) return answer;
			traffic.losesAnswer = false;
			throw new Error('The answer got lost.');
		},
		bootstrap: async (_slot, request) => bootstrapHouseholdSync(households, householdId, request),
		backfill: async (_slot, request) =>
			backfillHouseholdSync(households, householdId, member.userId, request)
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

/** Runs what a migration does to the data again. Its schema change is already in place. */
const rerunMigration = async (name: string) => {
	const migration = (await readD1MigrationFiles()).find((file) => file.name === name)!;
	const source = migration.source
		.split('--> statement-breakpoint')
		.filter((statement) => !statement.trimStart().startsWith('ALTER TABLE'))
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

describe('recipe versions across devices', () => {
	test('another member resolves every meal to the same version and never gets the recipe', async () => {
		const aliceDevice = await openDevice(alice);
		const bobDevice = await openDevice(bob);
		const recipe = await saveRecipe(aliceDevice);
		const plan = (date: string) =>
			planRecipeAsMeal(aliceDevice.database, aliceDevice.context, recipe.id, { date });
		const past = await plan('2020-01-01');
		const future = await plan('2099-01-01');
		const cooked = await plan('2099-01-02');
		await aliceDevice.sync();
		await bobDevice.sync();
		await saveMealCheckIn(bobDevice.database, bobDevice.context, cooked.id, {
			status: 'cooked',
			verdict: 'repeat'
		});
		await bobDevice.sync();

		await editRecipe(aliceDevice, recipe.id, 'Changed soup');
		await aliceDevice.sync();
		await bobDevice.sync();

		const expected = new Map([
			[past.id, 'Sunday soup'],
			[future.id, 'Changed soup'],
			[cooked.id, 'Sunday soup']
		]);
		expect(await titles(aliceDevice.database)).toEqual(expected);
		expect(await titles(bobDevice.database)).toEqual(expected);
		// Bob receives the versions, never the recipe, so it stays out of his menu.
		await expect(bobDevice.database.recipes.get(recipe.id)).resolves.toBeUndefined();
		await expect(bobDevice.database.recipeVersions.count()).resolves.toBe(2);
	});

	test('a meal that reaches D1 before its recipe’s versions is retried, not stored without them', async () => {
		const aliceDevice = await openDevice(alice);
		const recipe = await saveRecipe(aliceDevice);
		const meal = await planRecipeAsMeal(aliceDevice.database, aliceDevice.context, recipe.id, {
			date: '2099-01-01'
		});

		await expect(
			pushMeal(alice.userId, await aliceDevice.database.meals.get(meal.id))
		).rejects.toMatchObject({ code: 'source_recipe_pending' });
		await expect(
			d1.prepare('SELECT 1 FROM meals WHERE id = ?').bind(meal.id).first()
		).resolves.toBeNull();

		await aliceDevice.sync();
		await expect(
			d1.prepare('SELECT followed_recipe_id FROM meals WHERE id = ?').bind(meal.id).first()
		).resolves.toEqual({ followed_recipe_id: recipe.id });
	});

	test('two members who copy the same meal converge on the first copy without a notice', async () => {
		const aliceDevice = await openDevice(alice);
		const bobDevice = await openDevice(bob);
		const recipe = await saveRecipe(aliceDevice);
		const meal = await planRecipeAsMeal(aliceDevice.database, aliceDevice.context, recipe.id, {
			date: '2099-01-01'
		});
		await aliceDevice.sync();
		await bobDevice.sync();
		const rename = (device: Device, title: string) =>
			updateMealHeader(device.database, device.context, meal.id, {
				title,
				description: null,
				cookTimeMinutes: null
			});

		// Alice copies the edited recipe; Bob, who has not seen the edit yet, copies the old one.
		await editRecipe(aliceDevice, recipe.id, 'Changed soup');
		await aliceDevice.sync();
		await rename(aliceDevice, 'Alice’s soup');
		await aliceDevice.sync();
		await rename(bobDevice, 'Bob’s soup');
		await bobDevice.sync();
		await aliceDevice.sync();

		for (const device of [aliceDevice, bobDevice]) {
			const [shown] = await listHouseholdMeals(device.database, householdId);
			// Bob's header edit applies; his copy reached Alice's and changed no content.
			expect(shown).toMatchObject({ id: meal.id, title: 'Bob’s soup' });
			expect(shown!.ingredients.map(({ originalText }) => originalText)).toEqual(['1 kg tomatoes']);
			await expect(readUnseenRejections(device.database)).resolves.toEqual([]);
		}
	});

	test('the newest version matches the recipe after concurrent edits from two devices', async () => {
		const phone = await openDevice(alice);
		const laptop = await openDevice(alice);
		const recipe = await saveRecipe(phone, '2026-01-01T10:00:00.000Z');
		const meal = await planRecipeAsMeal(phone.database, phone.context, recipe.id, {
			date: '2099-01-01'
		});
		await phone.sync();
		await laptop.sync();

		// The phone edits first while offline; the laptop edits later and syncs first, so the
		// phone's older edit wins the recipe by commit order.
		await editRecipe(phone, recipe.id, 'Phone soup', '2026-01-02T10:00:00.000Z');
		await editRecipe(laptop, recipe.id, 'Laptop soup', '2026-01-02T11:00:00.000Z');
		await laptop.sync();
		await phone.sync();
		await laptop.sync();

		await expect(laptop.database.recipes.get(recipe.id)).resolves.toMatchObject({
			title: 'Phone soup'
		});
		expect(await titles(phone.database)).toEqual(new Map([[meal.id, 'Phone soup']]));
		expect(await titles(laptop.database)).toEqual(new Map([[meal.id, 'Phone soup']]));
	});

	test('an edit that lands while the Worker matches an older winning edit leaves the newest version matching', async () => {
		const tablet = await openDevice(alice);
		const laptop = await openDevice(alice);
		const recipe = await saveRecipe(tablet, '2026-01-01T10:00:00.000Z');
		await tablet.sync();
		await laptop.sync();
		await editRecipe(laptop, recipe.id, 'Laptop soup', '2026-01-03T10:00:00.000Z');
		await laptop.sync();
		await tablet.sync();
		await editRecipe(tablet, recipe.id, 'Newer concurrent edit', '2026-01-04T10:00:00.000Z');
		const storedTitle = async () =>
			(
				await d1
					.prepare('SELECT title FROM recipes WHERE id = ?')
					.bind(recipe.id)
					.first<{ title: string }>()
			)?.title;

		// The phone's older edit wins by commit order, so the Worker adds a version matching it in the
		// recipe's batch. The tablet's newer edit commits just before that batch, after the phone's
		// version reached D1.
		const phone = await openDevice(
			alice,
			undefined,
			beforeNextBatch(
				() => tablet.sync(),
				async () =>
					(await readRecipeVersions(d1, [recipe.id])).some(
						(version) => version.recipe?.title === 'Older winning edit'
					)
			)
		);
		await phone.sync();
		await editRecipe(phone, recipe.id, 'Older winning edit', '2026-01-02T10:00:00.000Z');
		await phone.sync();

		const versions = await readRecipeVersions(d1, [recipe.id]);
		expect(versions.map((version) => version.recipe?.title)).toContain('Newer concurrent edit');
		expect(newestContentVersion(versions)?.recipe.title).toBe(await storedTitle());
	});

	test('an older edit that wins by commit order is versioned even when its batch response is lost', async () => {
		const phone = await openDevice(alice);
		const laptop = await openDevice(alice);
		const recipe = await saveRecipe(phone, '2026-01-01T10:00:00.000Z');
		const meal = await planRecipeAsMeal(phone.database, phone.context, recipe.id, {
			date: '2099-01-01'
		});
		await phone.sync();
		await laptop.sync();
		await editRecipe(phone, recipe.id, 'Phone soup', '2026-01-02T10:00:00.000Z');
		await editRecipe(laptop, recipe.id, 'Laptop soup', '2026-01-02T11:00:00.000Z');
		await laptop.sync();

		// The phone's recipe batch commits, then its response is lost, so the push replays the receipt.
		const lostResponse = afterNextBatch(
			async () => {
				throw new Error('batch committed, then the response was lost');
			},
			async () =>
				(
					await d1
						.prepare('SELECT title FROM recipes WHERE id = ?')
						.bind(recipe.id)
						.first<{ title: string }>()
				)?.title === 'Phone soup'
		);
		await (await openDevice(alice, phone.database, lostResponse)).syncUser();

		expect(newestContentVersion(await readRecipeVersions(d1, [recipe.id]))?.recipe.title).toBe(
			'Phone soup'
		);
		await laptop.sync();
		expect(await titles(laptop.database)).toEqual(new Map([[meal.id, 'Phone soup']]));
	});
});

describe('recipe writes from MCP tools', () => {
	test('an earlier-started request that commits last leaves the newest version matching the recipe', async () => {
		const aliceDevice = await openDevice(alice);
		const recipe = await saveRecipe(aliceDevice, '2026-01-01T10:00:00.000Z');
		await aliceDevice.sync();
		const write = (port: D1RemoteDomainPort, title: string) =>
			port.writeUserRecipe({
				actorUserId: alice.userId,
				aggregate: { ...recipe, title },
				conflictGroups: ['header'],
				operation: 'upsert'
			});
		// Request B starts later and commits its recipe and version completely while request A waits
		// just before its recipe batch; A then wins the recipe by commit order.
		const laterRequest = async () => {
			await new Promise((resolve) => setTimeout(resolve, 5));
			await write(new D1RemoteDomainPort(d1, MCP_TEST_DEVICE), 'Later request');
		};
		await write(
			new D1RemoteDomainPort(beforeNextBatch(laterRequest), MCP_TEST_DEVICE),
			'Last committed request'
		);

		await expect(
			d1.prepare('SELECT title FROM recipes WHERE id = ?').bind(recipe.id).first()
		).resolves.toEqual({ title: 'Last committed request' });
		expect(newestContentVersion(await readRecipeVersions(d1, [recipe.id]))?.recipe.title).toBe(
			'Last committed request'
		);
	});

	test('an edit whose batch response is lost still commits its version', async () => {
		const aliceDevice = await openDevice(alice);
		const recipe = await saveRecipe(aliceDevice);
		await aliceDevice.sync();
		const lostResponse = afterNextBatch(async () => {
			throw new Error('batch committed, then the response was lost');
		});

		await expect(
			new D1RemoteDomainPort(lostResponse, MCP_TEST_DEVICE).writeUserRecipe({
				actorUserId: alice.userId,
				aggregate: { ...recipe, title: 'Acknowledged edit' },
				conflictGroups: ['header'],
				operation: 'upsert'
			})
		).resolves.toMatchObject({ title: 'Acknowledged edit' });
		expect(newestContentVersion(await readRecipeVersions(d1, [recipe.id]))?.recipe.title).toBe(
			'Acknowledged edit'
		);
	});

	test('a meal planned before a deletion keeps its content when an edit revives the recipe at once', async () => {
		const aliceDevice = await openDevice(alice);
		const recipe = await saveRecipe(aliceDevice, '2026-01-01T10:00:00.000Z');
		const meal = await planRecipeAsMeal(aliceDevice.database, aliceDevice.context, recipe.id, {
			date: '2099-01-01'
		});
		await aliceDevice.sync();
		const deletedAt = new Date().toISOString() as `${string}Z`;
		// A recent edit from another request revives the recipe as soon as the deletion commits.
		const revive = () =>
			new D1RemoteDomainPort(d1, MCP_TEST_DEVICE).writeUserRecipe({
				actorUserId: alice.userId,
				aggregate: { ...recipe, title: 'Restored edit' },
				conflictGroups: ['header'],
				operation: 'upsert'
			});

		await new D1RemoteDomainPort(afterNextBatch(revive), MCP_TEST_DEVICE).writeUserRecipe({
			actorUserId: alice.userId,
			aggregate: { ...recipe, deletedAt, updatedAt: deletedAt },
			conflictGroups: ['deletion'],
			operation: 'delete'
		});

		await expect(
			d1.prepare('SELECT title, deleted_at FROM recipes WHERE id = ?').bind(recipe.id).first()
		).resolves.toEqual({ title: 'Restored edit', deleted_at: null });
		await expect(
			new D1RemoteDomainPort(d1, MCP_TEST_DEVICE).getHouseholdMeal(householdId, meal.id)
		).resolves.toMatchObject({ title: 'Sunday soup' });
	});
});

describe('purging a recipe', () => {
	test('removes its versions only while no meal or check-in references it', async () => {
		const aliceDevice = await openDevice(alice);
		const planned = await saveRecipe(aliceDevice);
		const unplanned = await saveRecipe(aliceDevice);
		const meal = await planRecipeAsMeal(aliceDevice.database, aliceDevice.context, planned.id, {
			date: '2099-01-01'
		});
		await aliceDevice.sync();

		for (const { id } of [planned, unplanned]) {
			await permanentlyDeleteRecipe(aliceDevice.database, aliceDevice.recipeContext(), id);
		}
		await aliceDevice.sync();

		await expect(storedVersionIds(unplanned.id)).resolves.toEqual([]);
		// The device keeps only the deletion marker it uploaded; the recipe's content is gone.
		await expect(
			aliceDevice.database.recipeVersions
				.where('recipeId')
				.equals(unplanned.id)
				.filter(({ recipe }) => recipe !== null)
				.count()
		).resolves.toBe(0);
		await expect(storedVersionIds(planned.id)).resolves.not.toEqual([]);
		const bobDevice = await openDevice(bob);
		await bobDevice.sync();
		expect(await titles(bobDevice.database)).toEqual(new Map([[meal.id, 'Sunday soup']]));
	});

	test('from a device without the meals, still uploads its deletion marker for the meals elsewhere', async () => {
		const phone = await openDevice(alice);
		const recipe = await saveRecipe(phone);
		const meal = await planRecipeAsMeal(phone.database, phone.context, recipe.id, {
			date: '2099-01-01'
		});
		await phone.sync();
		// The laptop syncs Alice's recipes but has not loaded the household's meals.
		const laptop = await openDevice(alice);
		await laptop.syncUser();
		await permanentlyDeleteRecipe(laptop.database, laptop.recipeContext(), recipe.id);
		await laptop.syncUser();

		// A recent edit from the phone revives the recipe (spec §8.5).
		await editRecipe(phone, recipe.id, 'Revived edit');
		await phone.sync();

		const bobDevice = await openDevice(bob);
		await bobDevice.sync();
		expect(await titles(bobDevice.database)).toEqual(new Map([[meal.id, 'Sunday soup']]));
	});

	test('keeps the versions when a meal following the recipe commits just before the purge', async () => {
		const aliceDevice = await openDevice(alice);
		const recipe = await saveRecipe(aliceDevice);
		await aliceDevice.sync();
		const meal = await planRecipeAsMeal(aliceDevice.database, aliceDevice.context, recipe.id, {
			date: '2099-01-01'
		});
		const stored = await aliceDevice.database.meals.get(meal.id);
		await aliceDevice.database.meals.delete(meal.id);
		await aliceDevice.database.outbox.where('aggregateId').equals(meal.id).delete();
		await permanentlyDeleteRecipe(aliceDevice.database, aliceDevice.recipeContext(), recipe.id);
		// The meal reaches D1 just before the purge's batch, after the device decided to purge.
		const purgeBatch = beforeNextBatch(() => pushMeal(alice.userId, stored));
		const purging = await openDevice(alice, aliceDevice.database, purgeBatch);
		await purging.syncUser();

		await expect(
			d1.prepare('SELECT 1 FROM recipes WHERE id = ?').bind(recipe.id).first()
		).resolves.toBeNull();
		await expect(storedVersionIds(recipe.id)).resolves.not.toEqual([]);
	});
});

describe('who can follow and version a recipe', () => {
	test('a member cannot follow or version another member’s private recipe, and learns nothing', async () => {
		const aliceDevice = await openDevice(alice);
		const bobDevice = await openDevice(bob);
		const recipe = await saveRecipe(aliceDevice);
		await editRecipe(aliceDevice, recipe.id, 'Secret soup');
		await aliceDevice.sync();
		const now = new Date().toISOString();

		await expect(
			pushMeal(
				bob.userId,
				planRecipeFollowingMeal({ recipe, householdId, mealId: uuidv7(), occurredAt: now })
			)
		).resolves.toMatchObject({ status: 'rejected', errorCode: 'recipe_not_shared' });
		// Nor can Bob add a version that would change what Alice's meals show.
		const forged = recipeVersion({
			id: uuidv7(),
			recipeId: recipe.id,
			ownerUserId: bob.userId,
			effectiveAt: now,
			recipe: { ...recipe, ownerUserId: bob.userId, title: 'Forged soup' }
		});
		await expect(pushVersions(bob.userId, [forged])).resolves.toMatchObject([
			{ status: 'rejected', errorCode: 'recipe_not_owned' }
		]);

		await bobDevice.sync();
		await expect(bobDevice.database.recipeVersions.count()).resolves.toBe(0);
		const household = await d1
			.prepare(`SELECT payload FROM sync_changes WHERE audience_kind = 'household'`)
			.all<{ payload: string }>();
		expect(JSON.stringify(household.results)).not.toContain('Secret soup');
		expect(await storedVersionIds(recipe.id)).toHaveLength(2);
	});

	test('a member may plan a recipe the household already receives', async () => {
		const aliceDevice = await openDevice(alice);
		const recipe = await saveRecipe(aliceDevice);
		await planRecipeAsMeal(aliceDevice.database, aliceDevice.context, recipe.id, {
			date: '2099-01-01'
		});
		await aliceDevice.sync();

		const bobsMeal = planRecipeFollowingMeal({
			recipe,
			householdId,
			mealId: uuidv7(),
			occurredAt: new Date().toISOString()
		});
		await expect(pushMeal(bob.userId, bobsMeal)).resolves.toMatchObject({ status: 'accepted' });
	});
});

describe('a member leaving the household', () => {
	const revoke = (userId: string, database: D1Database = d1) =>
		new HouseholdAdministrationRepository(database).markMembershipRevoked(
			`membership_${userId}`,
			new Date().toISOString()
		);

	const followers = async (recipeId: string) =>
		(
			await d1
				.prepare('SELECT id FROM meals WHERE followed_recipe_id = ?')
				.bind(recipeId)
				.all<{ id: string }>()
		).results.map(({ id }) => id);

	test('copies the meals of their recipes as they showed, and their later edits stay private', async () => {
		const aliceDevice = await openDevice(alice);
		const bobDevice = await openDevice(bob);
		const recipe = await saveRecipe(aliceDevice);
		const meal = await planRecipeAsMeal(aliceDevice.database, aliceDevice.context, recipe.id, {
			date: '2099-01-01'
		});
		await aliceDevice.sync();
		await bobDevice.sync();

		await revoke(alice.userId);
		await editRecipe(aliceDevice, recipe.id, 'Private after leaving');
		await aliceDevice.syncUser();
		await bobDevice.sync();

		await expect(followers(recipe.id)).resolves.toEqual([]);
		await expect(bobDevice.database.meals.get(meal.id)).resolves.toMatchObject({
			title: 'Sunday soup',
			sourceRecipeId: recipe.id
		});
		expect(await titles(bobDevice.database)).toEqual(new Map([[meal.id, 'Sunday soup']]));
		const port = new D1RemoteDomainPort(d1, MCP_TEST_DEVICE);
		await expect(port.getHouseholdMeal(householdId, meal.id)).resolves.toMatchObject({
			title: 'Sunday soup',
			followsRecipe: false
		});
	});

	test.each([
		[
			'a new meal of their recipe commits between the revocation’s reads and its write',
			'meal-first'
		],
		['the revocation commits between a new meal’s reads and its write', 'revocation-first']
	] as const)('converges when %s', async (_name, order) => {
		const aliceDevice = await openDevice(alice);
		const recipe = await saveRecipe(aliceDevice);
		await planRecipeAsMeal(aliceDevice.database, aliceDevice.context, recipe.id, {
			date: '2099-01-01'
		});
		await aliceDevice.sync();
		const late = planRecipeFollowingMeal({
			recipe,
			householdId,
			mealId: uuidv7(),
			occurredAt: new Date().toISOString()
		});
		const pushLate = (database?: D1Database) => pushMeal(alice.userId, late, undefined, database);

		if (order === 'meal-first') {
			await revoke(
				alice.userId,
				beforeNextBatch(() => pushLate())
			);
			await expect(
				d1.prepare('SELECT title FROM meals WHERE id = ?').bind(late.id).first()
			).resolves.toEqual({ title: 'Sunday soup' });
		} else {
			await expect(pushLate(beforeNextBatch(() => revoke(alice.userId)))).resolves.toMatchObject({
				status: 'rejected',
				errorCode: 'recipe_not_shared'
			});
		}

		await expect(followers(recipe.id)).resolves.toEqual([]);
	});

	/**
	 * D1 whose next recipe-version read waits until Alice leaves and then edits her recipe in
	 * private, as when both land between a reader's meal read and its version read.
	 */
	const leavesBeforeVersionRead = (recipe: RecipeAggregate): D1Database => {
		let pending = true;
		const leaveThenEdit = async () => {
			await revoke(alice.userId);
			await new D1RemoteDomainPort(d1, MCP_TEST_DEVICE).writeUserRecipe({
				actorUserId: alice.userId,
				aggregate: { ...recipe, title: 'Private after leaving' },
				conflictGroups: ['header'],
				operation: 'upsert'
			});
		};
		return new Proxy(d1, {
			get(target, key) {
				if (key === 'prepare') {
					return (sql: string) => {
						const statement = target.prepare(sql);
						if (!pending || !sql.includes('FROM recipe_versions')) return statement;
						return {
							bind: (...values: unknown[]) => {
								const bound = statement.bind(...values);
								return {
									all: async () => {
										if (pending) {
											pending = false;
											await leaveThenEdit();
										}
										return bound.all();
									}
								};
							}
						};
					};
				}
				const value = Reflect.get(target, key);
				return typeof value === 'function' ? value.bind(target) : value;
			}
		});
	};

	test('a household bootstrap racing the departure never shares the leaver’s later edits', async () => {
		const aliceDevice = await openDevice(alice);
		const recipe = await saveRecipe(aliceDevice);
		const meal = await planRecipeAsMeal(aliceDevice.database, aliceDevice.context, recipe.id, {
			date: '2099-01-01'
		});
		await aliceDevice.sync();

		const page = await bootstrapHouseholdSync(
			new D1HouseholdSyncRepository(leavesBeforeVersionRead(recipe)),
			householdId,
			{
				protocolVersion: 1,
				deviceId: uuidv7(),
				audience: { kind: 'household', id: householdId },
				manifest: [],
				afterEntityKey: null,
				limit: 100
			}
		);

		expect(page.aggregates.map(({ entityId }) => entityId)).toContain(meal.id);
		expect(JSON.stringify(page.aggregates)).not.toContain('Private after leaving');
	});

	test('an MCP meal read racing the departure shows the copy, not the leaver’s later edit', async () => {
		const aliceDevice = await openDevice(alice);
		const recipe = await saveRecipe(aliceDevice);
		const meal = await planRecipeAsMeal(aliceDevice.database, aliceDevice.context, recipe.id, {
			date: '2099-01-01'
		});
		await aliceDevice.sync();

		const port = new D1RemoteDomainPort(leavesBeforeVersionRead(recipe), MCP_TEST_DEVICE);
		await expect(port.getHouseholdMeal(householdId, meal.id)).resolves.toMatchObject({
			title: 'Sunday soup',
			followsRecipe: false
		});
	});

	/** Alice’s recipe, planned and in D1, with one version. */
	const planned = async () => {
		const device = await openDevice(alice);
		const recipe = await saveRecipe(device);
		const meal = await planRecipeAsMeal(device.database, device.context, recipe.id, {
			date: '2099-01-01'
		});
		await device.sync();
		return { device, recipe, meal };
	};
	const storedMeal = (mealId: string) =>
		d1
			.prepare('SELECT title, followed_recipe_id AS follows FROM meals WHERE id = ?')
			.bind(mealId)
			.first();

	test('a check-in waits for the version it was cooked with, and the copy then shows that one', async () => {
		const { device, recipe, meal } = await planned();
		await editRecipe(device, recipe.id, 'Offline edit');
		await saveMealCheckIn(device.database, device.context, meal.id, {
			status: 'cooked',
			verdict: 'repeat'
		});
		const later = await planRecipeAsMeal(device.database, device.context, recipe.id);
		const checkIns = () =>
			d1.prepare('SELECT COUNT(*) AS count FROM meal_check_ins').first('count');

		// The household syncs before the person does. Only the check-in stays behind.
		await device.syncHousehold();
		await expect(checkIns()).resolves.toBe(0);
		await expect(storedMeal(later.id)).resolves.toEqual({ title: null, follows: recipe.id });
		await device.database.outbox
			.filter(({ status }) => status === 'pending')
			.modify({ nextAttemptAt: joinedAt });
		await device.sync();
		await expect(checkIns()).resolves.toBe(1);
		await editRecipe(device, recipe.id, 'After cooking');
		await device.syncUser();
		await revoke(alice.userId);

		await expect(storedMeal(meal.id)).resolves.toEqual({ title: 'Offline edit', follows: null });
	});

	test('a check-in names no version of another recipe, nor one its meal can’t have', async () => {
		const { device, meal } = await planned();
		const other = await saveRecipe(device);
		await device.syncUser();
		const [version] = await storedVersionIds(other.id);
		const pins = async (mealId: string | null, id: string = uuidv7()) => {
			const { checkIn } = await saveMealCheckIn(device.database, device.context, meal.id, {
				status: 'cooked',
				verdict: 'repeat'
			});
			await expect(
				pushCheckIn(alice.userId, { ...checkIn, id, mealId, recipeVersionId: version })
			).resolves.toMatchObject({ status: 'accepted' });
			return d1
				.prepare('SELECT recipe_version_id FROM meal_check_ins WHERE id = ?')
				.bind(id)
				.first('recipe_version_id');
		};

		await expect(pins(meal.id)).resolves.toBeNull();
		await expect(pins(null)).resolves.toBeNull();
	});

	const membershipOf = (userId: string) =>
		d1
			.prepare(
				'SELECT membership_id AS id, status FROM household_memberships WHERE workos_user_id = ?'
			)
			.bind(userId)
			.first();

	/** Leaves no recipe in D1, nor a change that still holds one. */
	const loseRecipes = () =>
		d1.batch([
			d1.prepare('DELETE FROM recipes'),
			d1.prepare("DELETE FROM sync_changes WHERE entity_kind = 'recipe'")
		]);

	test.each([
		['the version its check-in names is not in D1', 'pin', 'Sunday soup'],
		['its recipe came before any version with content', 'content', 'Sunday soup'],
		['nothing of its recipe is left', 'everything', 'Meal']
	] as const)('ends the link of a meal when %s', async (_name, missing, title) => {
		const { device, recipe, meal } = await planned();
		await saveMealCheckIn(device.database, device.context, meal.id, {
			status: 'cooked',
			verdict: 'repeat'
		});
		await device.sync();
		if (missing === 'pin') {
			await d1.prepare('UPDATE meal_check_ins SET recipe_version_id = ?').bind(uuidv7()).run();
		} else {
			await d1.prepare('UPDATE recipe_versions SET recipe = NULL').run();
		}
		if (missing === 'everything') await loseRecipes();

		await revoke(alice.userId);

		await expect(followers(recipe.id)).resolves.toEqual([]);
		await expect(storedMeal(meal.id)).resolves.toEqual({ title, follows: null });
		await expect(membershipOf(alice.userId)).resolves.toMatchObject({ status: 'revoked' });
	});

	const administration = (database: D1Database = d1) =>
		new HouseholdAdministrationRepository(database);
	const identityOf = (userId: string, id = `membership_${userId}`) => ({
		id,
		householdId,
		workosUserId: userId,
		roleSlug: 'member' as const,
		permissions: [...permissions],
		directoryManaged: false,
		createdAt: joinedAt,
		updatedAt: joinedAt
	});
	const storedNow = () => readStoredMemberships(d1, { householdId });
	/** Alice joins again, which gives her a new membership, and plans her recipe. */
	const rejoinAndPlan = async (recipe: RecipeAggregate) => {
		await administration().projectMembership(
			identityOf(alice.userId, 'membership_again'),
			await storedNow(),
			new Date().toISOString()
		);
		const meal = planRecipeFollowingMeal({
			recipe,
			householdId,
			mealId: uuidv7(),
			occurredAt: new Date().toISOString(),
			options: { date: '2099-01-01' }
		});
		await expect(pushMeal(alice.userId, meal)).resolves.toMatchObject({ status: 'accepted' });
		return meal;
	};

	test('a refresh from before someone rejoined leaves their new membership and meals alone', async () => {
		const { recipe } = await planned();
		let meal: { readonly id: string } | undefined;

		await administration(
			beforeNextBatch(async () => {
				meal = await rejoinAndPlan(recipe);
			})
		).projectMemberships([identityOf(bob.userId)], await storedNow(), new Date().toISOString());

		await expect(membershipOf(alice.userId)).resolves.toEqual({
			id: 'membership_again',
			status: 'active'
		});
		await expect(followers(recipe.id)).resolves.toContain(meal!.id);
	});

	test('a refresh from before someone left doesn’t bring them back', async () => {
		await planned();
		const asked = await storedNow();
		await revoke(alice.userId);
		const refresh = (before: typeof asked) =>
			administration().projectMemberships(
				[identityOf(alice.userId), identityOf(bob.userId)],
				before,
				'2999-01-01T00:00:00.000Z'
			);

		await refresh(asked);
		await expect(membershipOf(alice.userId)).resolves.toMatchObject({ status: 'revoked' });

		// One that asked after she left knows better.
		await refresh(await storedNow());
		await expect(membershipOf(alice.userId)).resolves.toMatchObject({ status: 'active' });
	});

	test.each([
		[
			'an answer about one member',
			async () =>
				administration().projectMembership(
					identityOf(alice.userId, 'membership_again'),
					await storedNow(),
					new Date().toISOString()
				)
		],
		[
			'a refresh',
			async () =>
				administration().projectMemberships(
					[identityOf(alice.userId, 'membership_again'), identityOf(bob.userId)],
					await storedNow(),
					new Date().toISOString()
				)
		],
		[
			'a sign-in',
			async () =>
				discoverActiveHouseholds({
					database: d1,
					workosUserId: alice.userId,
					asked: await storedNow(),
					liveMemberships: [
						{
							membershipId: 'membership_again',
							householdId,
							householdName: 'Family',
							roleSlug: 'member',
							permissions: [...permissions]
						}
					],
					now: new Date().toISOString()
				})
		]
	] as const)(
		'someone %s shows under a new membership left first, and then joined',
		async (_name, answer) => {
			const { device, recipe, meal } = await planned();

			await answer();

			await expect(membershipOf(alice.userId)).resolves.toEqual({
				id: 'membership_again',
				status: 'active'
			});
			await expect(storedMeal(meal.id)).resolves.toEqual({ title: 'Sunday soup', follows: null });
			await editRecipe(device, recipe.id, 'Not planned here any more');
			await device.syncUser();
			const { results } = await d1
				.prepare("SELECT payload FROM sync_changes WHERE audience_kind = 'household'")
				.all();
			expect(JSON.stringify(results)).not.toContain('Not planned here any more');
		}
	);

	test('a departure whose answer got lost leaves a rejoined member alone', async () => {
		const { recipe } = await planned();
		let meal: { readonly id: string } | undefined;

		await revoke(
			alice.userId,
			afterNextBatch(async () => {
				meal = await rejoinAndPlan(recipe);
				throw new Error('The answer got lost.');
			})
		);

		await expect(membershipOf(alice.userId)).resolves.toEqual({
			id: 'membership_again',
			status: 'active'
		});
		await expect(followers(recipe.id)).resolves.toEqual([meal!.id]);
	});

	test('a departure writes nothing for a household that is gone', async () => {
		const { recipe } = await planned();
		await d1.prepare('UPDATE recipe_versions SET recipe = NULL').run();
		await loseRecipes();
		expect(await followers(recipe.id)).toHaveLength(1);
		const purge = () =>
			d1.batch(
				[
					'DELETE FROM households',
					...['changes', 'entity_versions', 'scope_state', 'tombstones'].map(
						(table) => `DELETE FROM sync_${table} WHERE audience_kind = 'household'`
					)
				].map((sql) => d1.prepare(sql))
			);

		await revoke(alice.userId, beforeNextBatch(purge));

		await expect(
			d1
				.prepare(
					`SELECT (SELECT COUNT(*) FROM sync_changes WHERE audience_kind = 'household')
					 + (SELECT COUNT(*) FROM sync_tombstones WHERE audience_kind = 'household')
					 + (SELECT COUNT(*) FROM sync_scope_state WHERE audience_kind = 'household') AS rows`
				)
				.first('rows')
		).resolves.toBe(0);
	});

	test('a new membership waits when the old one was seen again in between', async () => {
		const { meal } = await planned();
		const asked = await storedNow();
		const answer = async (id: string, before: typeof asked) =>
			administration().projectMembership(
				identityOf(alice.userId, id),
				before,
				new Date().toISOString()
			);
		// Another refresh with the old membership lands first, and raises the revision by one.
		await answer(`membership_${alice.userId}`, asked);

		await answer('membership_again', asked);
		await expect(membershipOf(alice.userId)).resolves.toEqual({
			id: `membership_${alice.userId}`,
			status: 'active'
		});

		await answer('membership_again', await storedNow());
		await expect(membershipOf(alice.userId)).resolves.toEqual({
			id: 'membership_again',
			status: 'active'
		});
		await expect(storedMeal(meal.id)).resolves.toEqual({ title: 'Sunday soup', follows: null });
	});

	/** Everything D1 holds of the household, to see that nothing changed. */
	const everything = async () =>
		Promise.all(
			['household_memberships', 'meals', 'sync_changes', 'sync_entity_versions'].map(
				async (table) => (await d1.prepare(`SELECT * FROM ${table}`).all()).results
			)
		);

	test('ending a membership that already ended does nothing at all', async () => {
		await planned();
		await revoke(alice.userId);
		const before = await everything();

		await revoke(alice.userId);

		await expect(everything()).resolves.toEqual(before);
	});

	test.each([
		['a plain title', null],
		['the last title it had itself', 'Our own name']
	] as const)(
		'the migration ends the links that departures once left, with %s',
		async (_name, title) => {
			const bobDevice = await openDevice(bob);
			const { device, recipe, meal } = await planned();
			await bobDevice.sync();
			expect(await titles(bobDevice.database)).toEqual(new Map([[meal.id, 'Sunday soup']]));
			if (title !== null) {
				await d1
					.prepare(
						`UPDATE sync_changes SET payload = json_set(payload, '$.payload.aggregate.title', ?)
						 WHERE audience_kind = 'household' AND entity_id = ?`
					)
					.bind(title, meal.id)
					.run();
			}
			await d1
				.prepare("UPDATE household_memberships SET status = 'revoked' WHERE workos_user_id = ?")
				.bind(alice.userId)
				.run();
			await editRecipe(device, recipe.id, 'Private after leaving');
			await device.syncUser();

			await rerunMigration('0006_membership_revision.sql');

			await expect(
				d1
					.prepare(
						`SELECT title, date, source_recipe_id AS source, followed_recipe_id AS follows
						 FROM meals WHERE id = ?`
					)
					.bind(meal.id)
					.first()
			).resolves.toEqual({
				title: title ?? 'Meal',
				date: '2099-01-01',
				source: null,
				follows: null
			});
			// A device that has the meal gets it, and one that starts fresh.
			for (const held of [bobDevice, await openDevice(bob)]) {
				await held.sync();
				expect(await titles(held.database)).toEqual(new Map([[meal.id, title ?? 'Meal']]));
			}
			await updateMealHeader(bobDevice.database, bobDevice.context, meal.id, {
				title: 'Pasta',
				description: null,
				cookTimeMinutes: null
			});
			await bobDevice.sync();
			await expect(storedMeal(meal.id)).resolves.toEqual({ title: 'Pasta', follows: null });
		}
	);

	test('the migration leaves the links of members alone', async () => {
		await planned();
		const before = await everything();
		await rerunMigration('0006_membership_revision.sql');
		await expect(everything()).resolves.toEqual(before);
	});

	test('a record with one ID for two lines is refused, and a copy of a stored one keeps both', async () => {
		const { device, recipe, meal } = await planned();
		const [version] = await device.database.recipeVersions.toArray();
		const [line] = recipe.ingredients;
		const twice = {
			...recipe,
			ingredients: [line!, { ...line!, lineIndex: 1, originalText: 'and more tomatoes' }]
		};
		await expect(
			pushVersions(alice.userId, [{ ...version, id: uuidv7(), recipe: twice }])
		).resolves.toMatchObject([{ status: 'rejected', errorCode: 'part_id_repeated' }]);
		await expect(
			pushMeal(alice.userId, {
				...copyRecipeIntoMeal(
					planRecipeFollowingMeal({
						recipe,
						householdId,
						mealId: uuidv7(),
						occurredAt: joinedAt
					}),
					twice
				)
			})
		).resolves.toMatchObject({ status: 'rejected', errorCode: 'part_id_repeated' });

		await d1.prepare('UPDATE recipe_versions SET recipe = ?').bind(JSON.stringify(twice)).run();
		await revoke(alice.userId);

		const { results } = await d1
			.prepare('SELECT id, original_text AS text FROM meal_ingredients ORDER BY line_index')
			.all<{ id: string; text: string }>();
		expect(results.map(({ text }) => text)).toEqual([line!.originalText, 'and more tomatoes']);
		const change = await d1
			.prepare(
				`SELECT payload FROM sync_changes WHERE audience_kind = 'household' AND entity_id = ?
				 ORDER BY seq DESC LIMIT 1`
			)
			.bind(meal.id)
			.first<string>('payload');
		expect(
			(
				JSON.parse(change!) as {
					payload: { aggregate: { ingredients: { id: string }[] } };
				}
			).payload.aggregate.ingredients.map(({ id }) => id)
		).toEqual(results.map(({ id }) => id));
	});

	test('a check-in loses its version when its meal gets another recipe, before or as it lands', async () => {
		const { device, recipe, meal } = await planned();
		const other = await saveRecipe(device);
		const elsewhere = await planRecipeAsMeal(device.database, device.context, other.id);
		await device.sync();
		const { checkIn } = await saveMealCheckIn(device.database, device.context, meal.id, {
			status: 'cooked',
			verdict: 'repeat'
		});
		const pin = () =>
			d1
				.prepare('SELECT recipe_version_id FROM meal_check_ins WHERE id = ?')
				.bind(checkIn.id)
				.first('recipe_version_id');
		await expect(pushCheckIn(alice.userId, checkIn)).resolves.toMatchObject({ status: 'accepted' });
		await expect(pin()).resolves.toBe(checkIn.recipeVersionId);

		// Its version stays with it when the meal goes, but doesn't move along to another meal.
		await pushCheckIn(alice.userId, { ...checkIn, mealId: null });
		await expect(pin()).resolves.toBe(checkIn.recipeVersionId);
		const copy = copyRecipeIntoMeal(
			planRecipeFollowingMeal({
				recipe: other,
				householdId,
				mealId: elsewhere.id,
				occurredAt: new Date().toISOString()
			}),
			other
		);
		await pushMeal(alice.userId, copy);
		await pushCheckIn(alice.userId, { ...checkIn, mealId: elsewhere.id });
		await expect(pin()).resolves.toBeNull();

		const replaceMeal = async () => {
			await new D1RemoteDomainPort(d1, MCP_TEST_DEVICE).writeHouseholdMeal({
				actorUserId: alice.userId,
				householdId,
				aggregate: {
					...(await device.database.meals.get(meal.id)),
					deletedAt: new Date().toISOString()
				} as never,
				conflictGroups: ['deletion'],
				operation: 'delete'
			});
			await expect(
				pushMeal(
					alice.userId,
					planRecipeFollowingMeal({
						recipe: other,
						householdId,
						mealId: meal.id,
						occurredAt: new Date().toISOString()
					})
				)
			).resolves.toMatchObject({ status: 'accepted' });
		};
		expect(recipe.id).not.toBe(other.id);
		await pushCheckIn(alice.userId, checkIn, beforeNextBatch(replaceMeal));
		await expect(pin()).resolves.toBeNull();
	});

	test('in a backfill, only the check-in without its version waits', async () => {
		const { device, meal } = await planned();
		const other = await planRecipeAsMeal(device.database, device.context, meal.sourceRecipeId!);
		await device.sync();
		const checkIns = await Promise.all(
			[meal.id, other.id].map(
				async (id) =>
					(
						await saveMealCheckIn(device.database, device.context, id, {
							status: 'cooked',
							verdict: 'repeat'
						})
					).checkIn
			)
		);
		const [waiting, ready] = [{ ...checkIns[0]!, recipeVersionId: uuidv7() }, checkIns[1]!];

		const { receipts } = await backfillHouseholdSync(
			new D1HouseholdSyncRepository(d1),
			householdId,
			alice.userId,
			{
				protocolVersion: 1,
				deviceId: uuidv7(),
				audience: { kind: 'household', id: householdId },
				checkpoint: {
					entityKind: 'meal_check_in',
					lastAggregateId: null,
					processedCount: 0,
					priorityBoundary: null
				},
				mutations: [waiting, ready].map((checkIn) => ({
					schemaVersion: CURRENT_SCHEMA_VERSION,
					mutationId: uuidv7(),
					originDeviceId: uuidv7(),
					entityKind: 'meal_check_in' as const,
					entityId: checkIn.id,
					conflictGroups: ['response'] as [string],
					operation: 'upsert' as const,
					occurredAt: checkIn.updatedAt,
					aggregate: checkIn
				}))
			}
		);

		expect(receipts.map(({ status }) => status)).toEqual(['accepted']);
		await expect(d1.prepare('SELECT id FROM meal_check_ins').first('id')).resolves.toBe(ready.id);
	});

	test('a link that a departure left behind shares nothing', async () => {
		const { device, recipe } = await planned();
		await d1
			.prepare("UPDATE household_memberships SET status = 'revoked' WHERE workos_user_id = ?")
			.bind(alice.userId)
			.run();
		await editRecipe(device, recipe.id, 'Private after leaving');
		await device.syncUser();

		const { aggregates } = await bootstrapHouseholdSync(
			new D1HouseholdSyncRepository(d1),
			householdId,
			{
				protocolVersion: 1,
				deviceId: uuidv7(),
				audience: { kind: 'household', id: householdId },
				manifest: [],
				afterEntityKey: null,
				limit: 100
			}
		);
		expect(aggregates.map(({ entityKind }) => entityKind)).toEqual(['meal']);
	});

	test('the copy shows what the next check-in was cooked with when the first names no version', async () => {
		const { device, recipe, meal } = await planned();
		const bobDevice = await openDevice(bob);
		await bobDevice.sync();
		await saveMealCheckIn(device.database, device.context, meal.id, {
			status: 'cooked',
			verdict: 'repeat'
		});
		await device.sync();
		await d1.prepare('UPDATE meal_check_ins SET recipe_version_id = ?').bind(uuidv7()).run();
		await editRecipe(device, recipe.id, 'With cream');
		await device.syncUser();
		const { checkIn } = await saveMealCheckIn(bobDevice.database, bobDevice.context, meal.id, {
			status: 'cooked',
			verdict: 'repeat'
		});

		// Bob’s arrives after the departure was planned, right before it is written.
		await revoke(
			alice.userId,
			beforeNextBatch(() => pushCheckIn(bob.userId, checkIn))
		);
		await bobDevice.sync();

		await expect(bobDevice.database.meals.get(meal.id)).resolves.toMatchObject({
			title: 'Sunday soup',
			sourceRecipeId: recipe.id
		});
	});

	/** An edit of the recipe that only Alice’s device has, and a way to delete the meal. */
	const editAndUnplan = async (
		{ device, recipe, meal }: Awaited<ReturnType<typeof planned>>,
		title: string
	) => {
		await editRecipe(device, recipe.id, title);
		const edit = (await device.database.recipeVersions.toArray()).find(
			(version) => (version.recipe as { title: string }).title === title
		)!;
		const stored = await device.database.meals.get(meal.id);
		const unplan = () =>
			new D1RemoteDomainPort(d1, MCP_TEST_DEVICE).writeHouseholdMeal({
				actorUserId: bob.userId,
				householdId,
				aggregate: { ...stored, deletedAt: new Date().toISOString() } as never,
				conflictGroups: ['deletion'],
				operation: 'delete'
			});
		return { edit, unplan };
	};

	test('a new meal brings an edit that landed after the last other meal went', async () => {
		const start = await planned();
		const bobDevice = await openDevice(bob);
		await bobDevice.sync();
		const { edit, unplan } = await editAndUnplan(start, 'Edited in between');
		const next = planRecipeFollowingMeal({
			recipe: start.recipe,
			householdId,
			mealId: uuidv7(),
			occurredAt: new Date().toISOString(),
			options: { date: '2099-01-01' }
		});

		const between = beforeNextBatch(async () => {
			await unplan();
			await pushVersions(alice.userId, [edit]);
		});
		await expect(pushMeal(alice.userId, next, undefined, between)).resolves.toMatchObject({
			status: 'accepted'
		});
		await bobDevice.sync();

		expect(await titles(bobDevice.database)).toEqual(new Map([[next.id, 'Edited in between']]));
	});

	test('an edit racing the last meal of its recipe stays private', async () => {
		const { edit, unplan } = await editAndUnplan(await planned(), 'Private again');

		await expect(
			pushVersions(alice.userId, [edit], beforeNextBatch(unplan))
		).resolves.toMatchObject([{ status: 'accepted' }]);

		const { results } = await d1
			.prepare("SELECT payload FROM sync_changes WHERE audience_kind = 'household'")
			.all<{ payload: string }>();
		expect(JSON.stringify(results)).not.toContain('Private again');
	});
});

describe('what outlives a purged household whose unit it used', () => {
	const mug = { unitId: 'mug', baseUnitId: 'mug' };
	const port = () => new D1RemoteDomainPort(d1, MCP_TEST_DEVICE);
	const writeRecipe = (recipe: RecipeAggregate, conflictGroups: [string, ...string[]]) =>
		port().writeUserRecipe({
			actorUserId: alice.userId,
			aggregate: recipe,
			conflictGroups,
			operation: recipe.deletedAt === null ? 'upsert' : 'delete'
		});
	const moveToBin = async (id: string) => {
		const recipe = (await port().getUserRecipe(alice.userId, id))!;
		const deletedAt = new Date().toISOString() as `${string}Z`;
		await writeRecipe({ ...recipe, deletedAt }, ['deletion']);
	};
	const purge = (database: D1Database = d1, householdLimit?: number, rowBatchSize?: number) =>
		purgeExpiredHouseholds({
			repository: new BillingRepository(database),
			householdLimit,
			rowBatchSize,
			stripe: {} as never,
			now: new Date().toISOString(),
			deleteWorkOSOrganization: async () => undefined
		});
	/** A household whose time to recover is over, with the foods and units that `catalog` inserts. */
	const storeExpiredHousehold = (...catalog: string[]) =>
		d1.batch([
			d1.prepare("INSERT INTO households (household_id, name) VALUES ('org_gone', 'Gone')"),
			d1.prepare(
				`INSERT INTO household_deletion_requests
				 (household_id, requester_user_id, state, refunded_amount_minor, requested_at, recoverable_until)
				 VALUES ('org_gone', '${alice.userId}', 'recoverable', 0, '2000-01-01T00:00:00.000Z',
				  '2000-02-01T00:00:00.000Z')`
			),
			...catalog.map((statement) => d1.prepare(statement))
		]);
	/** Alice's recipe, saved from a household that is about to go, with its unit in a line and a step. */
	const recipeWithMug = async () => {
		const device = await openDevice(alice);
		const { id } = await saveRecipe(device);
		await device.sync();
		await storeExpiredHousehold(
			`INSERT INTO units (id, base_unit_id, to_base_factor, source, household_id)
			 VALUES ('mug', 'mug', 1, 'community', 'org_gone')`
		);
		const stored = (await port().getUserRecipe(alice.userId, id))!;
		const recipe: RecipeAggregate = {
			...stored,
			savedFromHouseholdId: 'org_gone',
			ingredients: [{ ...stored.ingredients[0]!, ...mug }],
			instructionEvents: [
				{
					id: uuidv7(),
					recipeInstructionId: stored.instructions[0]!.id,
					kind: 'duration',
					appliance: null,
					sourceText: 'a mug',
					value: 1,
					baseValue: 1,
					...mug,
					confidence: 1,
					createdAt: stored.createdAt
				}
			]
		};
		await writeRecipe(recipe, ['header', 'ingredients', 'instructions']);
		return { device, recipe };
	};
	const heldRecipe = async (device: Device, id: string) =>
		(await device.database.recipes.get(id)) as unknown as RecipeAggregate;

	test.each(['in use', 'in the bin'] as const)(
		'a recipe %s and a meal keep their words, on every device',
		async (state) => {
			const { device, recipe } = await recipeWithMug();
			const meal = copyRecipeIntoMeal(
				planRecipeFollowingMeal({
					recipe,
					householdId,
					mealId: uuidv7(),
					occurredAt: new Date().toISOString()
				}),
				recipe
			);
			await expect(pushMeal(alice.userId, meal)).resolves.toMatchObject({ status: 'accepted' });
			if (state === 'in the bin') await moveToBin(recipe.id);
			await device.sync();
			expect((await heldRecipe(device, recipe.id)).instructionEvents).toHaveLength(1);

			await expect(purge()).resolves.toMatchObject({ purged: ['org_gone'] });

			const fresh = await openDevice(alice);
			for (const held of [device, fresh]) {
				await held.sync();
				const after = await heldRecipe(held, recipe.id);
				const planned = (await held.database.meals.get(meal.id)) as unknown as typeof meal;
				for (const record of [after, planned]) {
					expect(record.ingredients).toMatchObject([
						{
							originalText: recipe.ingredients[0]!.originalText,
							unitId: null,
							baseUnitId: null
						}
					]);
					expect(record.instructions).toMatchObject([{ text: recipe.instructions[0]!.text }]);
					expect(record.instructionEvents).toEqual([]);
				}
				expect(after.savedFromHouseholdId).toBeNull();
				expect(after.deletedAt === null).toBe(state === 'in use');
			}
			// It can still go to the bin and come back, which writes the whole recipe again.
			if (state === 'in use') await moveToBin(recipe.id);
			else {
				await writeRecipe({ ...(await heldRecipe(fresh, recipe.id)), deletedAt: null }, [
					'deletion'
				]);
			}
			await device.sync();
			expect((await heldRecipe(device, recipe.id)).deletedAt === null).toBe(state !== 'in use');
		}
	);

	test('an edit that lands during the purge stays', async () => {
		const { recipe } = await recipeWithMug();
		const claimed = async () =>
			(await d1
				.prepare("SELECT 1 FROM household_deletion_requests WHERE state = 'requested'")
				.first()) !== null;
		const editing = beforeNextBatch(async () => {
			const stored = (await port().getUserRecipe(alice.userId, recipe.id))!;
			await writeRecipe(
				{
					...stored,
					title: 'Tomato soup',
					ingredients: [{ ...stored.ingredients[0]!, originalText: '2 mugs of tomatoes' }]
				},
				['header', 'ingredients']
			);
		}, claimed);

		await expect(purge(editing)).resolves.toMatchObject({ purged: ['org_gone'] });

		await expect(port().getUserRecipe(alice.userId, recipe.id)).resolves.toMatchObject({
			title: 'Tomato soup',
			savedFromHouseholdId: null,
			ingredients: [{ originalText: '2 mugs of tomatoes', unitId: null }],
			instructionEvents: []
		});
	});

	test('a household waits for the next night when a recipe can’t be written', async () => {
		const { recipe } = await recipeWithMug();
		await d1
			.prepare(
				`CREATE TRIGGER broken BEFORE UPDATE ON recipes
				 BEGIN SELECT RAISE(ABORT, 'broken'); END`
			)
			.run();

		await expect(purge()).resolves.toMatchObject({ purged: [], pending: ['org_gone'] });
		await expect(d1.prepare("SELECT id FROM units WHERE id = 'mug'").first('id')).resolves.toBe(
			'mug'
		);
		await expect(port().getUserRecipe(alice.userId, recipe.id)).resolves.toMatchObject({
			ingredients: [mug]
		});

		await d1.prepare('DROP TRIGGER broken').run();
		await expect(purge()).resolves.toMatchObject({ purged: ['org_gone'] });
	});

	test('a device drops a link only when the purge took it, not when the server never had it', async () => {
		const { device, recipe } = await recipeWithMug();
		await device.sync();
		await expect(heldRecipe(device, recipe.id)).resolves.toMatchObject({ ingredients: [mug] });
		// Another device rewrote the lines without a link that it couldn't send.
		await writeRecipe(
			{ ...recipe, ingredients: [{ ...recipe.ingredients[0]!, unitId: null, baseUnitId: null }] },
			['ingredients']
		);
		await device.sync();
		await expect(heldRecipe(device, recipe.id)).resolves.toMatchObject({ ingredients: [mug] });

		// Another line has a food that only this device knows, from a household that doesn't sync.
		const [line] = recipe.ingredients;
		const other = {
			...line!,
			id: uuidv7(),
			lineIndex: 1,
			foodId: null,
			unitId: null,
			baseUnitId: null
		};
		await writeRecipe({ ...recipe, ingredients: [line!, other] }, ['ingredients']);
		await device.sync();
		await device.database.recipes.update(recipe.id, {
			ingredients: [line!, { ...other, foodId: 'crisp' }]
		});
		await purge();
		await device.sync();
		await expect(heldRecipe(device, recipe.id)).resolves.toMatchObject({
			ingredients: [{ unitId: null, baseUnitId: null }, { foodId: 'crisp' }]
		});
	});

	describe('a food someone can’t eat', () => {
		const crispRow = {
			status: 'in_review',
			source: 'community',
			submittedByUserId: null,
			householdId: 'org_gone',
			correctsId: null,
			defaultMeasureUnitId: null,
			defaultMeasureBaseUnitId: null,
			schemaVersion: 1,
			revision: 1,
			createdAt: joinedAt,
			updatedAt: joinedAt,
			deletedAt: null,
			conflictClocks: {}
		} as const;
		/** The household’s own food, on a device of its member Alice. */
		const holdCrisp = async ({ database }: Device) => {
			const membership = await database.memberships.get(`membership_${alice.userId}`);
			await database.memberships.put({
				...membership!,
				membershipId: `gone_${alice.userId}`,
				householdId: 'org_gone'
			});
			await database.foods.put({ ...crispRow, id: 'crisp', mergedIntoId: null });
			await database.foodAliases.put({
				...crispRow,
				id: 'crisp-name',
				foodId: 'crisp',
				alias: 'Peanut crisp',
				pluralAlias: null,
				locale: 'en',
				sourceDomain: null,
				defaultForLocale: true
			});
		};
		const storeCrisp = (...members: string[]) =>
			storeExpiredHousehold(
				"INSERT INTO foods (id, source, household_id) VALUES ('crisp', 'community', 'org_gone')",
				`INSERT INTO food_aliases (id, food_id, alias, locale, source, household_id)
				 VALUES ('crisp-name', 'crisp', 'Peanut crisp', 'en', 'community', 'org_gone')`,
				...members.map(
					(userId) =>
						`INSERT INTO household_memberships (membership_id, household_id, workos_user_id,
						  role_slug, permissions, status, workos_created_at, last_verified_at)
						 VALUES ('gone_${userId}', 'org_gone', '${userId}', 'member', '[]', 'active',
						  '${joinedAt}', '${joinedAt}')`
				)
			);
		const avoid = (device: Device, member: typeof alice, reason: string, id = uuidv7()) =>
			upsertTaxonomyRecord(
				{
					database: device.database,
					authSlotId: member.slot,
					originDeviceId: device.context.originDeviceId
				},
				'userFoodPreference',
				{ id, workosUserId: member.userId, foodId: 'crisp', preference: 'disallowed', reason }
			);
		/** Sends a preference that its device made under an ID of its own, without a name. */
		const note = (
			workosUserId: string,
			foodId: string,
			occurredAt = new Date().toISOString() as `${string}Z`,
			receivedAt: string = occurredAt,
			reason = 'Allergy'
		) => {
			const id = uuidv7();
			const originDeviceId = uuidv7();
			return new D1UserSyncRepository(d1).commit({
				actorUserId: workosUserId,
				deviceId: originDeviceId,
				mode: 'live',
				receivedAt,
				mutation: {
					schemaVersion: CURRENT_SCHEMA_VERSION,
					mutationId: uuidv7(),
					originDeviceId,
					entityKind: 'userFoodPreference',
					entityId: id,
					conflictGroups: ['row'],
					operation: 'upsert',
					occurredAt,
					aggregate: {
						id,
						workosUserId,
						foodId,
						preference: 'disallowed',
						reason,
						schemaVersion: 1,
						revision: 0,
						createdAt: occurredAt,
						updatedAt: occurredAt,
						deletedAt: null,
						conflictClocks: {}
					}
				}
			});
		};
		const avoided = async (userId: string, households: readonly string[] = []) =>
			(await port().getUserFoodProfile(userId, households)).userFoodPreferences;
		/** The first page of the household’s bootstrap for this person. */
		const firstPage = (userId: string) =>
			bootstrapHouseholdSync(
				new D1HouseholdSyncRepository(d1),
				householdId,
				{
					protocolVersion: 1,
					deviceId: uuidv7(),
					audience: { kind: 'household', id: householdId },
					afterEntityKey: null,
					limit: 100,
					manifest: []
				},
				userId
			);
		/** Everything D1 would ever tell a household, now or when someone joins it. */
		const toldToHouseholds = async () => {
			const { results } = await d1
				.prepare("SELECT payload FROM sync_changes WHERE audience_kind = 'household'")
				.all();
			return JSON.stringify([results, await firstPage(alice.userId), await firstPage(bob.userId)]);
		};

		test('stays known to that person alone, also when they changed it offline before', async () => {
			const phone = await openDevice(alice);
			const laptop = await openDevice(alice);
			await storeCrisp(alice.userId);
			await holdCrisp(phone);
			const { id } = await avoid(phone, alice, 'Allergy');
			await phone.sync();
			await laptop.sync();
			// An older app sends no name, and doesn’t know the food any more.
			await holdCrisp(laptop);
			await avoid(laptop, alice, 'Severe allergy', id);
			await laptop.database.userFoodPreferences.update(id, { foodName: undefined });

			await expect(purge()).resolves.toMatchObject({ purged: ['org_gone'] });
			await laptop.sync();
			await phone.sync();
			const fresh = await openDevice(alice);
			await fresh.sync();

			const known = { id, foodId: 'crisp', foodName: 'Peanut crisp', reason: 'Severe allergy' };
			await expect(avoided(alice.userId)).resolves.toMatchObject([known]);
			for (const { database } of [phone, laptop, fresh]) {
				await expect(database.userFoodPreferences.toArray()).resolves.toMatchObject([known]);
			}
			await expect(
				d1
					.prepare('SELECT COUNT(*) AS n FROM food_aliases a WHERE a.alias = ?')
					.bind('Peanut crisp')
					.first('n')
			).resolves.toBe(0);
			await expect(toldToHouseholds()).resolves.not.toContain('Peanut crisp');
			// What she would bring to a household she joins later.
			const joining = [{ membershipId: `membership_${alice.userId}`, householdId }];
			await expect(
				newMemberCatalogStatements(d1, alice.userId, joining, new Date().toISOString())
			).resolves.toEqual([]);
		});

		test('reaches D1 when it was first noted offline before the purge', async () => {
			const phone = await openDevice(alice);
			await storeCrisp(alice.userId);
			await holdCrisp(phone);
			await avoid(phone, alice, 'Allergy');

			await expect(purge()).resolves.toMatchObject({ purged: ['org_gone'] });
			await phone.sync();

			await expect(avoided(alice.userId)).resolves.toMatchObject([
				{ foodId: 'crisp', foodName: 'Peanut crisp', reason: 'Allergy' }
			]);
		});

		test('gets the name of its own food, and only while its person is in the household', async () => {
			await storeCrisp(alice.userId, bob.userId);
			const add = (household: string, id: string, alias: string) =>
				d1.batch([
					d1
						.prepare("INSERT INTO foods (id, source, household_id) VALUES (?, 'community', ?)")
						.bind(id, household),
					d1
						.prepare(
							`INSERT INTO food_aliases (id, food_id, alias, locale, source, household_id)
							 VALUES ('name of ' || ?1, ?1, ?2, 'en', 'community', ?3)`
						)
						.bind(id, alias, household)
				]);
			await d1.batch([
				d1.prepare("INSERT INTO households (household_id, name) VALUES ('org_other', 'Other')"),
				d1
					.prepare(
						`INSERT INTO household_memberships (membership_id, household_id, workos_user_id,
						  role_slug, permissions, status, workos_created_at, last_verified_at)
						 VALUES ('other_bob', 'org_other', ?, 'member', '[]', 'active', ?, ?)`
					)
					.bind(bob.userId, joinedAt, joinedAt)
			]);
			await add('org_gone', 'apple-mix', 'Apple mix');
			await add('org_gone', 'dip', 'Sesame dip');
			await add('org_other', 'bar', 'Cashew bar');
			await note(alice.userId, 'crisp');
			await note(alice.userId, 'dip');
			await note(bob.userId, 'dip');
			await note(bob.userId, 'bar');
			await d1
				.prepare(
					`UPDATE household_memberships SET status = 'revoked'
					 WHERE household_id = 'org_gone' AND workos_user_id = ?`
				)
				.bind(alice.userId)
				.run();
			// After Alice left. She can know the ID from a recipe that Bob shared with her.
			await add('org_gone', 'cake', 'Birthday cake');
			await d1.prepare("UPDATE food_aliases SET alias = 'Secret' WHERE food_id = 'crisp'").run();
			await note(alice.userId, 'cake');
			await note(alice.userId, 'crisp');

			await expect(purge()).resolves.toMatchObject({ purged: ['org_gone'] });

			const names = async (userId: string) =>
				Object.fromEntries(
					(await avoided(userId, ['org_other'])).map(({ foodId, foodName }) => [foodId, foodName])
				);
			await expect(names(alice.userId)).resolves.toEqual({
				crisp: 'Peanut crisp',
				dip: 'Sesame dip',
				cake: null
			});
			await expect(names(bob.userId)).resolves.toEqual({ dip: 'Sesame dip', bar: 'Cashew bar' });
		});

		test('is named to an agent only when it can access the household, or that is gone', async () => {
			await storeCrisp(alice.userId);
			const ask = async (tool: string, households: readonly string[], args = {}) =>
				JSON.stringify(
					await tools
						.find(({ name }) => name === tool)!
						.handler(
							{
								principal: {
									keyId: 'key',
									ownerUserId: alice.userId,
									scopes: MAAL_API_SCOPES,
									effectiveHouseholds: households.map((id) => ({
										householdId: id,
										householdName: id,
										membershipId: `${id} member`,
										roleSlug: 'member',
										permissions: ['recipes:read', 'recipes:write']
									})),
									authenticatedAt: joinedAt
								},
								domain: port()
							} as unknown as McpContext,
							args
						)
				);
			const crisp = { foodId: 'crisp', preference: 'disallowed', reason: 'Allergy' };

			const written = await ask('set_food_preference', [householdId], crisp);
			expect(written).toContain('Allergy');
			expect(written).not.toContain('Peanut crisp');
			const read = await ask('get_food_profile', [householdId]);
			expect(read).toContain('Allergy');
			expect(read).not.toContain('Peanut crisp');
			const both = await ask('get_food_profile', [householdId, 'org_gone']);
			expect(both).toContain('Peanut crisp');

			await expect(purge()).resolves.toMatchObject({ purged: ['org_gone'] });
			await expect(ask('get_food_profile', [householdId])).resolves.toContain('Peanut crisp');
		});

		test('gets its name while the household is only half deleted', async () => {
			await storeCrisp(alice.userId);
			await d1
				.prepare("INSERT INTO meals (id, household_id, title) VALUES ('m', 'org_gone', 'Soup')")
				.run();
			// One row a night, and the meals go first.
			await expect(purge(d1, undefined, 1)).resolves.toMatchObject({ pending: ['org_gone'] });

			await note(alice.userId, 'crisp');

			await expect(purge()).resolves.toMatchObject({ purged: ['org_gone'] });
			await expect(avoided(alice.userId)).resolves.toMatchObject([{ foodName: 'Peanut crisp' }]);
		});

		test('takes a later change that another device made offline before the purge', async () => {
			await storeCrisp(alice.userId);
			// The first device’s clock runs two hours ahead.
			await note(alice.userId, 'crisp', '2026-02-01T14:00:00.000Z', '2026-02-01T12:00:00.000Z');
			await expect(purge()).resolves.toMatchObject({ purged: ['org_gone'] });

			const later = await note(
				alice.userId,
				'crisp',
				'2026-02-01T13:00:00.000Z',
				new Date().toISOString(),
				'Severe allergy'
			);

			expect(later).toMatchObject({ status: 'accepted' });
			await expect(avoided(alice.userId)).resolves.toMatchObject([
				{ foodName: 'Peanut crisp', reason: 'Severe allergy' }
			]);
		});

		test('can still be changed on a new device, which never had the food', async () => {
			const phone = await openDevice(alice);
			await storeCrisp(alice.userId);
			await holdCrisp(phone);
			const { id } = await avoid(phone, alice, 'Allergy');
			await phone.sync();
			await expect(purge()).resolves.toMatchObject({ purged: ['org_gone'] });
			const fresh = await openDevice(alice);
			await fresh.sync();

			await avoid(fresh, alice, 'Severe allergy', id);
			await fresh.sync();

			const changed = { id, foodId: 'crisp', foodName: 'Peanut crisp', reason: 'Severe allergy' };
			await expect(fresh.database.userFoodPreferences.toArray()).resolves.toMatchObject([changed]);
			await expect(avoided(alice.userId)).resolves.toMatchObject([changed]);
			// A new preference still needs its food.
			await expect(avoid(fresh, alice, 'Allergy')).rejects.toThrow('does not exist');
		});

		test('keeps its food when a new device is backed up and restored', async () => {
			const phone = await openDevice(alice);
			await storeCrisp(alice.userId);
			await holdCrisp(phone);
			await avoid(phone, alice, 'Allergy');
			await phone.sync();
			await expect(purge()).resolves.toMatchObject({ purged: ['org_gone'] });
			const fresh = await openDevice(alice);
			await fresh.sync();
			await applyHouseholdBootstrap(
				fresh.database,
				{ authSlotId: alice.slot, householdId },
				await firstPage(alice.userId)
			);
			await expect(fresh.database.foods.get('crisp')).resolves.toBeUndefined();
			await fresh.database.households.put(familyKitchen);
			const archive = await decodePortableArchive(
				await exportPortableArchive(fresh.database, alice.profileId)
			);

			const restored = await openDevice(alice);
			await restored.database.households.put(familyKitchen);
			await commitPortableImport(
				restored.database,
				await planPortableImport(restored.database, archive, alice.profileId)
			);

			await expect(restored.database.userFoodPreferences.toArray()).resolves.toMatchObject([
				{ foodId: 'crisp', foodName: 'Peanut crisp', reason: 'Allergy' }
			]);
		});

		test('is not named to someone else who uses the same device', async () => {
			const shared = await openDevice(alice);
			await storeCrisp(alice.userId);
			await holdCrisp(shared);
			const bobs = await openDevice(bob, shared.database);

			await avoid(bobs, bob, 'Allergy');
			await bobs.sync();

			await expect(
				d1.prepare('SELECT food_id, food_name, reason FROM user_food_preferences').all()
			).resolves.toMatchObject({
				results: [{ food_id: 'crisp', food_name: null, reason: 'Allergy' }]
			});
		});

		test('tells its name to nobody from outside the household', async () => {
			const phone = await openDevice(bob);
			await storeCrisp(alice.userId);
			// Bob knows only the ID, from a recipe.
			await phone.database.foods.put({ ...crispRow, id: 'crisp', mergedIntoId: null });
			await avoid(phone, bob, 'Allergy');
			await phone.sync();
			await expect(avoided(bob.userId)).resolves.toMatchObject([{ foodName: null }]);

			await expect(purge()).resolves.toMatchObject({ purged: ['org_gone'] });

			await expect(avoided(bob.userId)).resolves.toMatchObject([
				{ foodId: 'crisp', foodName: null, reason: 'Allergy' }
			]);
		});
	});

	test('a household that waits says why, and lets the others go first', async () => {
		await recipeWithMug();
		await d1.batch(
			[
				"INSERT INTO households (household_id, name) VALUES ('org_free', 'Free')",
				`INSERT INTO household_deletion_requests
				 (household_id, requester_user_id, state, refunded_amount_minor, requested_at, recoverable_until)
				 VALUES ('org_free', '${alice.userId}', 'recoverable', 0, '2000-01-02T00:00:00.000Z',
				  '2000-02-02T00:00:00.000Z')`,
				`CREATE TRIGGER broken BEFORE UPDATE ON recipes
				 BEGIN SELECT RAISE(ABORT, 'broken'); END`
			].map((statement) => d1.prepare(statement))
		);
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

		// One household a night, and the one that waits is the oldest.
		await expect(purge(d1, 1)).resolves.toMatchObject({ purged: [], pending: ['org_gone'] });
		expect(warn.mock.calls.map(([line]) => JSON.parse(String(line)))).toEqual([
			{
				event: 'household_purge_waits',
				householdId: 'org_gone',
				since: '2000-02-01T00:00:00.000Z',
				recipes: 1,
				meals: 0
			}
		]);
		await expect(purge(d1, 1)).resolves.toMatchObject({ purged: ['org_free'], pending: [] });
		await expect(purge(d1, 1)).resolves.toMatchObject({ purged: [], pending: ['org_gone'] });
		warn.mockRestore();
	});

	test('a household waits when an edit uses its unit again right after the cleanup', async () => {
		const { device, recipe } = await recipeWithMug();
		const claimed = async () =>
			(await d1
				.prepare("SELECT 1 FROM household_deletion_requests WHERE state = 'requested'")
				.first()) !== null;
		const editing = afterNextBatch(async () => {
			await writeRecipe({ ...recipe, title: 'By the mug' }, [
				'header',
				'ingredients',
				'instructions'
			]);
		}, claimed);

		await expect(purge(editing)).resolves.toMatchObject({ purged: [], pending: ['org_gone'] });
		const agree = async () => {
			const row = (await port().getUserRecipe(alice.userId, recipe.id))!;
			const payload = await d1
				.prepare(
					`SELECT payload FROM sync_changes WHERE audience_kind = 'user' AND entity_id = ?
					 ORDER BY seq DESC LIMIT 1`
				)
				.bind(recipe.id)
				.first<string>('payload');
			const logged = (JSON.parse(payload!) as { payload: { aggregate: RecipeAggregate } }).payload
				.aggregate;
			for (const { ingredients, instructionEvents, savedFromHouseholdId } of [row, logged]) {
				expect([
					ingredients.map(({ unitId }) => unitId),
					instructionEvents.map(({ unitId }) => unitId),
					savedFromHouseholdId
				]).toEqual([
					row.ingredients.map(({ unitId }) => unitId),
					row.instructionEvents.map(({ unitId }) => unitId),
					row.savedFromHouseholdId
				]);
			}
			return row;
		};
		await expect(agree()).resolves.toMatchObject({
			ingredients: [mug],
			instructionEvents: [mug],
			savedFromHouseholdId: 'org_gone'
		});

		await expect(purge()).resolves.toMatchObject({ purged: ['org_gone'] });
		await expect(agree()).resolves.toMatchObject({
			title: 'By the mug',
			ingredients: [{ unitId: null }],
			instructionEvents: [],
			savedFromHouseholdId: null
		});
		await device.sync();
		await expect(heldRecipe(device, recipe.id)).resolves.toMatchObject({
			title: 'By the mug',
			ingredients: [{ unitId: null }]
		});
	});
});

describe('a recipe edit racing the first meal of it', () => {
	test.each([
		['the edit commits between the meal’s reads and its write', 'meal-first'],
		['the meal commits between the edit’s reads and its write', 'edit-first']
	] as const)('the household gets the edit when %s', async (_name, order) => {
		const aliceDevice = await openDevice(alice);
		const bobDevice = await openDevice(bob);
		const recipe = await saveRecipe(aliceDevice);
		await aliceDevice.sync();
		const meal = await planRecipeAsMeal(aliceDevice.database, aliceDevice.context, recipe.id, {
			date: '2099-01-01'
		});
		await editRecipe(aliceDevice, recipe.id, 'Changed soup');
		const edit = (await aliceDevice.database.recipeVersions.toArray()).find(
			(version) => (version.recipe as { title: string }).title === 'Changed soup'
		)!;
		const pushEdit = (database?: D1Database) => pushVersions(alice.userId, [edit], database);
		const pushPlan = async (database?: D1Database) =>
			pushMeal(alice.userId, await aliceDevice.database.meals.get(meal.id), undefined, database);

		if (order === 'meal-first') await pushPlan(beforeNextBatch(pushEdit));
		else await pushEdit(beforeNextBatch(pushPlan));
		await bobDevice.sync();

		expect(await titles(bobDevice.database)).toEqual(new Map([[meal.id, 'Changed soup']]));
	});
});

describe('one thing made on two devices while apart', () => {
	const minutesAgo = (minutes: number) =>
		new Date(Date.now() - minutes * 60_000).toISOString() as `${string}Z`;
	const twoDevices = async () => {
		const phone = await openDevice(alice);
		const laptop = await openDevice(alice);
		const recipe = await saveRecipe(phone, minutesAgo(1000));
		const planned = { ...phone.context, occurredAt: minutesAgo(1000) };
		const meal = await planRecipeAsMeal(phone.database, planned, recipe.id, {
			date: '2099-01-01'
		});
		await phone.sync();
		await laptop.sync();
		return { phone, laptop, recipe, meal };
	};
	const threeDevices = async () => {
		const two = await twoDevices();
		const tablet = await openDevice(alice);
		await tablet.sync();
		return { ...two, tablet };
	};
	const checkIn = (
		device: Device,
		mealId: string,
		minutes: number,
		status: 'cooked' | 'skipped',
		verdict: 'repeat' | 'avoid'
	) =>
		saveMealCheckIn(
			device.database,
			{ ...device.context, occurredAt: minutesAgo(minutes) },
			mealId,
			{ status, verdict }
		);
	const unsent = ({ database }: Device) =>
		database.outbox.filter(({ status }) => status === 'pending' || status === 'sending').count();
	/** Everything both devices and D1 hold of one meal’s check-in and status. */
	const expectEverywhere = async (
		held: readonly Device[],
		mealId: string,
		status: string,
		verdict: string
	) => {
		const { results } = await d1.prepare('SELECT id, verdict FROM meal_check_ins').all();
		expect(results).toMatchObject([{ verdict }]);
		await expect(
			d1.prepare('SELECT status FROM meals WHERE id = ?').bind(mealId).first('status')
		).resolves.toBe(status);
		for (const device of held) {
			await expect(device.database.mealCheckIns.toArray()).resolves.toMatchObject(results);
			await expect(device.database.meals.get(mealId)).resolves.toMatchObject({ status });
			await expect(unsent(device)).resolves.toBe(0);
		}
	};
	const stamped = (at: `${string}Z`) => ({
		id: uuidv7(),
		schemaVersion: 1 as const,
		revision: 1,
		createdAt: at,
		updatedAt: at,
		deletedAt: null,
		conflictClocks: { row: { occurredAt: at, originDeviceId: uuidv7(), mutationId: uuidv7() } }
	});
	const oven = (minutes: number, notes: string) => ({
		...stamped(minutesAgo(minutes)),
		householdId,
		appliance: 'oven' as const,
		available: true,
		notes
	});
	const unsentRow = (
		authSlotId: string,
		entry: ReturnType<typeof oven>,
		occurredAt: `${string}Z`
	): OutboxRecord => ({
		mutationId: uuidv7(),
		authSlotId,
		scopeKind: 'household',
		scopeId: householdId,
		status: 'pending',
		occurredAt,
		aggregateId: entry.id,
		entityKind: 'householdAppliance',
		conflictGroup: 'row',
		operation: 'upsert',
		originDeviceId: uuidv7(),
		payload: null,
		nextAttemptAt: joinedAt,
		attempts: 0
	});
	const pushOven = (
		entry: Omit<ReturnType<typeof oven>, 'appliance'> & { appliance: 'oven' | 'microwave' }
	) => pushMeal(alice.userId, entry, ['row'], d1, 'householdAppliance', entry.updatedAt);

	test.each([
		['later', 2, 'skipped', 'avoid', 0],
		['earlier', 8, 'cooked', 'repeat', 1]
	] as const)(
		'a check-in made %s on the device that syncs last, with the status it gave the meal',
		async (_name, laptopMinutes, status, verdict, notices) => {
			const { phone, laptop, recipe, meal } = await twoDevices();
			await checkIn(phone, meal.id, 5, 'cooked', 'repeat');
			await checkIn(laptop, meal.id, laptopMinutes, 'skipped', 'avoid');
			const next = await planRecipeAsMeal(laptop.database, laptop.context, recipe.id);

			await phone.sync();
			await laptop.sync();
			await phone.sync();

			await expectEverywhere([phone, laptop], meal.id, status, verdict);
			await expect(readUnseenRejections(laptop.database)).resolves.toHaveLength(notices);
			await expect(
				d1.prepare('SELECT 1 AS present FROM meals WHERE id = ?').bind(next.id).first()
			).resolves.toEqual({ present: 1 });
		}
	);

	test('a check-in that lost keeps what else the person did to the meal', async () => {
		const { phone, laptop, meal } = await twoDevices();
		await checkIn(phone, meal.id, 5, 'cooked', 'repeat');
		await checkIn(laptop, meal.id, 8, 'skipped', 'avoid');
		await updateMealHeader(laptop.database, laptop.context, meal.id, {
			title: 'Our soup',
			description: null,
			cookTimeMinutes: null
		});

		await phone.sync();
		await laptop.sync();
		await phone.sync();

		await expectEverywhere([phone, laptop], meal.id, 'cooked', 'repeat');
		expect((await titles(phone.database)).get(meal.id)).toBe('Our soup');
	});

	test('a check-in that merged tells nobody it was replaced when its answer got lost', async () => {
		const { phone, laptop, meal } = await twoDevices();
		await checkIn(phone, meal.id, 5, 'cooked', 'repeat');
		await checkIn(laptop, meal.id, 2, 'skipped', 'avoid');
		// The laptop first hears of the phone’s check-in as the merged one, which is its own.
		const racing = await openDevice(
			alice,
			laptop.database,
			beforeNextBatch(() => phone.syncHousehold())
		);

		await racing.syncHouseholdLosingAnswer();
		await phone.sync();

		await expectEverywhere([phone, laptop], meal.id, 'skipped', 'avoid');
		await expect(readUnseenRejections(laptop.database)).resolves.toEqual([]);
	});

	test('a check-in that lands between a pull and the push still merges by time', async () => {
		const { phone, laptop, meal } = await twoDevices();
		await checkIn(phone, meal.id, 5, 'cooked', 'repeat');
		await checkIn(laptop, meal.id, 8, 'skipped', 'avoid');
		// The laptop pulls nothing new, and the phone’s check-in lands before the laptop’s push.
		const racing = await openDevice(
			alice,
			laptop.database,
			beforeNextBatch(() => phone.syncHousehold())
		);

		await racing.syncHousehold();
		await laptop.sync();
		await phone.sync();

		await expectEverywhere([phone, laptop], meal.id, 'cooked', 'repeat');
	});

	test.each([
		'a newer one lands right after it',
		'its answer gets lost and a newer one lands',
		'an older app sends the status last'
	] as const)('an older check-in leaves the meal its status when %s', async (when) => {
		const { phone, laptop, tablet, meal } = await threeDevices();
		await checkIn(phone, meal.id, 5, 'cooked', 'repeat');
		await checkIn(laptop, meal.id, 8, 'skipped', 'avoid');
		if (when === 'a newer one lands right after it') {
			const landing = afterNextBatch(() => phone.syncHousehold());
			await (await openDevice(alice, laptop.database, landing)).syncHousehold();
		} else if (when === 'its answer gets lost and a newer one lands') {
			await laptop.syncHouseholdLosingAnswer(() => phone.syncHousehold());
		} else {
			await laptop.sync();
			await phone.sync();
			await expect(
				pushMeal(
					alice.userId,
					{ ...meal, status: 'skipped' },
					['status'],
					d1,
					'meal',
					minutesAgo(8)
				)
			).resolves.toMatchObject({ status: 'rejected', errorCode: 'historical_loser' });
		}

		for (const device of [tablet, laptop, phone]) await device.sync();

		await expectEverywhere([phone, laptop, tablet], meal.id, 'cooked', 'repeat');
	});

	test.each([
		['after', 2, 'planned', 0],
		['before', 8, 'cooked', 1]
	] as const)(
		'a status set on purpose %s someone checked in',
		async (_name, laptopMinutes, status, notices) => {
			const { phone, laptop, tablet, meal } = await threeDevices();
			await checkIn(phone, meal.id, 5, 'cooked', 'repeat');
			const context = { ...laptop.context, occurredAt: minutesAgo(laptopMinutes) };
			await setMealStatus(laptop.database, context, meal.id, 'planned');

			for (const device of [phone, laptop, tablet, phone]) await device.sync();

			await expectEverywhere([phone, laptop, tablet], meal.id, status, 'repeat');
			await expect(readUnseenRejections(laptop.database)).resolves.toHaveLength(notices);
		}
	);

	test('two changes of one known check-in keep the note and the status of the later one', async () => {
		const { phone, laptop, tablet, meal } = await threeDevices();
		await checkIn(tablet, meal.id, 30, 'cooked', 'avoid');
		for (const device of [tablet, phone, laptop]) await device.sync();
		await checkIn(phone, meal.id, 5, 'cooked', 'repeat');
		await checkIn(laptop, meal.id, 8, 'skipped', 'avoid');

		for (const device of [phone, laptop, tablet, phone]) await device.sync();

		await expectEverywhere([phone, laptop, tablet], meal.id, 'cooked', 'repeat');
		await expect(readUnseenRejections(laptop.database)).resolves.toHaveLength(1);
	});

	test('a device whose clock runs ahead doesn’t have the last word', async () => {
		const { phone, laptop, tablet, meal } = await threeDevices();
		await checkIn(phone, meal.id, -60, 'cooked', 'repeat');
		await phone.sync();
		// The tablet hasn’t seen that one, and the laptop has.
		await checkIn(tablet, meal.id, 0, 'skipped', 'avoid');
		for (const device of [tablet, phone, laptop]) await device.sync();
		await expectEverywhere([phone, laptop], meal.id, 'skipped', 'avoid');
		await checkIn(laptop, meal.id, 0, 'cooked', 'repeat');

		for (const device of [laptop, tablet, phone]) await device.sync();

		await expectEverywhere([phone, laptop, tablet], meal.id, 'cooked', 'repeat');
	});

	test('a deleted meal stays deleted after a change that took a later time', async () => {
		const { phone, laptop, tablet, meal } = await threeDevices();
		await checkIn(phone, meal.id, -60, 'cooked', 'repeat');
		await phone.sync();
		await laptop.sync();
		await setMealStatus(laptop.database, laptop.context, meal.id, 'planned');
		await deleteMeal(laptop.database, laptop.context, meal.id);

		for (const device of [laptop, tablet, phone]) await device.sync();

		await expect(
			d1
				.prepare('SELECT 1 AS present FROM meals WHERE id = ? AND deleted_at IS NULL')
				.bind(meal.id)
				.first()
		).resolves.toBeNull();
		for (const { database } of [phone, laptop, tablet]) {
			const held = await database.meals.get(meal.id);
			expect(held === undefined || held.deletedAt !== null).toBe(true);
			await expect(unsent({ database } as Device)).resolves.toBe(0);
		}
	});

	test.each(['one request', 'two requests'] as const)(
		'a check-in and its status from a fast clock stay together in %s',
		async (sent) => {
			const { phone, laptop, tablet, meal } = await threeDevices();
			await checkIn(phone, meal.id, -60, 'cooked', 'repeat');
			const between = async () => {
				await checkIn(laptop, meal.id, 0, 'skipped', 'avoid');
				await laptop.syncHousehold();
			};
			if (sent === 'one request') {
				const landing = afterNextBatch(between);
				await (await openDevice(alice, phone.database, landing)).syncHousehold();
			} else {
				const status = (await phone.database.outbox.toArray()).find(
					(row) => row.entityKind === 'meal' && row.status === 'pending'
				)!;
				await phone.database.outbox.update(status.mutationId, {
					nextAttemptAt: '2099-01-01T00:00:00.000Z'
				});
				await phone.syncHousehold();
				await between();
				await phone.database.outbox.update(status.mutationId, { nextAttemptAt: joinedAt });
				await phone.syncHousehold();
			}

			for (const device of [tablet, laptop, phone]) await device.sync();

			await expectEverywhere([phone, laptop, tablet], meal.id, 'skipped', 'avoid');
		}
	);

	test.each(['appliance', 'preference'] as const)(
		'the last of two changes to one %s in a request counts, also from a fast clock',
		async (kind) => {
			const isAppliance = kind === 'appliance';
			const now = new Date();
			const at = [-60, -61].map((minutes) => minutesAgo(minutes));
			const send = (id: string, times: readonly `${string}Z`[]) => {
				const originDeviceId = uuidv7();
				const mutations = times.map((time, index) => ({
					schemaVersion: CURRENT_SCHEMA_VERSION,
					mutationId: uuidv7(),
					originDeviceId,
					entityId: id,
					conflictGroups: ['row'] as [string],
					operation: 'upsert' as const,
					occurredAt: time,
					aggregate: {
						...stamped(time),
						id,
						...(isAppliance
							? { householdId, appliance: 'oven', available: true, notes: `change ${index}` }
							: {
									workosUserId: alice.userId,
									foodId: 'flour',
									preference: 'disallowed',
									reason: `change ${index}`
								})
					}
				}));
				const request = { protocolVersion: 1 as const, deviceId: originDeviceId, baseCursor: null };
				const household = {
					...request,
					audience: { kind: 'household', id: householdId },
					mutations: mutations.map((one) => ({
						...one,
						entityKind: 'householdAppliance' as const
					}))
				} as const;
				const user = {
					...request,
					audience: { kind: 'user', id: alice.userId },
					mutations: mutations.map((one) => ({
						...one,
						entityKind: 'userFoodPreference' as const
					}))
				} as const;
				const [households, users] = [
					new D1HouseholdSyncRepository(d1),
					new D1UserSyncRepository(d1)
				];
				return isAppliance
					? pushHouseholdSync(households, householdId, alice.userId, household, () => now)
					: pushUserSync(users, alice.userId, user, () => now);
			};
			await send(uuidv7(), [minutesAgo(30)]);

			const { receipts } = await send(uuidv7(), at);

			expect(receipts.map(({ status }) => status)).toEqual(['accepted', 'accepted']);
			// At the same time, the one of another device stays.
			await expect(send(uuidv7(), at.slice(0, 1))).resolves.toMatchObject({
				receipts: [{ status: 'rejected', errorCode: 'historical_loser' }]
			});
			await expect(
				d1
					.prepare(
						isAppliance
							? 'SELECT notes AS last FROM household_appliances'
							: 'SELECT reason AS last FROM user_food_preferences'
					)
					.all()
			).resolves.toMatchObject({ results: [{ last: 'change 1' }] });
		}
	);

	test('an appliance that becomes another one, and is added again, between two pulls', async () => {
		const { phone, laptop, tablet } = await threeDevices();
		const first = oven(30, 'from the phone');
		await pushOven(first);
		await tablet.sync();
		// The tablet edits the one it knows, and the laptop adds its own.
		await tablet.database.householdAppliances.update(first.id, { notes: 'from the tablet' });
		await tablet.database.outbox.add(unsentRow(alice.slot, first, minutesAgo(20)));
		await laptop.database.householdAppliances.put(oven(25, 'from the laptop'));
		await pushOven({ ...first, appliance: 'microwave', updatedAt: minutesAgo(15) });
		const second = oven(10, 'the new oven');
		await pushOven(second);

		for (const device of [laptop, tablet, phone]) await device.sync();

		for (const device of [phone, laptop, tablet]) {
			const held = await device.database.householdAppliances.toArray();
			expect(held.toSorted((left, right) => left.id.localeCompare(right.id))).toMatchObject([
				{ id: first.id, appliance: 'microwave', notes: 'from the phone' },
				{ id: second.id, appliance: 'oven', notes: 'the new oven' }
			]);
			await expect(unsent(device)).resolves.toBe(0);
		}
	});

	test('an appliance that is another one by the end of a page makes room for no other', async () => {
		const { phone, laptop } = await twoDevices();
		const own = oven(25, 'from the laptop');
		await laptop.database.householdAppliances.put(own);
		await laptop.database.outbox.add(unsentRow(alice.slot, own, own.updatedAt));
		const first = oven(30, 'from the phone');
		await pushOven(first);
		await pushOven({ ...first, appliance: 'microwave', updatedAt: minutesAgo(15) });

		for (const device of [laptop, phone]) await device.sync();

		for (const device of [phone, laptop]) {
			const held = await device.database.householdAppliances.toArray();
			expect(held.map(({ appliance, notes }) => [appliance, notes]).toSorted()).toEqual([
				['microwave', 'from the phone'],
				['oven', 'from the laptop']
			]);
		}
	});

	test('someone who signed out doesn’t change what the others on the device see', async () => {
		const shared = await openDevice(alice);
		const bobs = await openDevice(bob, shared.database);
		const own = oven(1, 'from Alice');
		await shared.database.householdAppliances.put(own);
		await shared.database.outbox.add(unsentRow(alice.slot, own, own.updatedAt));
		await finalizeProfileSignOut(shared.database, alice.profileId);
		const first = oven(5, 'from the phone');
		await pushOven(first);

		await bobs.sync();
		await expect(shared.database.householdAppliances.toArray()).resolves.toMatchObject([
			{ id: first.id, notes: 'from the phone' }
		]);

		// Hers goes up once she is back.
		await shared.database.authSlots.update(alice.slot, { sessionState: 'authenticated' });
		await shared.sync();
		await expect(
			d1.prepare('SELECT id, notes FROM household_appliances').all()
		).resolves.toMatchObject({ results: [{ id: first.id, notes: 'from Alice' }] });
	});

	test.each([
		['newer', 1, 'from the laptop'],
		['older', 9, 'from the phone']
	] as const)(
		'an appliance from before the laptop synced, when it is %s',
		async (_name, laptopMinutes, notes) => {
			const { phone, laptop } = await twoDevices();
			await laptop.database.householdAppliances.put(oven(laptopMinutes, 'from the laptop'));
			const first = oven(5, 'from the phone');
			await pushOven(first);

			await laptop.sync();
			await phone.sync();

			for (const device of [phone, laptop]) {
				await expect(device.database.householdAppliances.toArray()).resolves.toMatchObject([
					{ id: first.id, notes }
				]);
				await expect(unsent(device)).resolves.toBe(0);
			}
		}
	);

	test.each([
		['older than the edit on a later page', 20, 'edited on the phone'],
		['newer than every edit', 1, 'from the laptop']
	] as const)(
		'an appliance merges with all of a pull of more than one page, when it is %s',
		async (_name, laptopMinutes, notes) => {
			const { phone, laptop, meal } = await twoDevices();
			const first = oven(30, 'from the phone');
			await pushOven(first);
			// 110 more meals like the planned one, so the edit of the oven comes on the second page.
			await d1
				.prepare(
					`INSERT INTO sync_changes (mutation_id, actor_user_id, origin_device_id, audience_kind,
					  audience_id, entity_kind, entity_id, conflict_group, operation, resulting_revision,
					  occurred_at, payload)
					 SELECT json_extract(ids.value, '$[0]'), c.actor_user_id, c.origin_device_id,
					  c.audience_kind, c.audience_id, c.entity_kind, json_extract(ids.value, '$[1]'),
					  c.conflict_group, c.operation, c.resulting_revision, c.occurred_at,
					  json_set(c.payload, '$.payload.aggregate.id', json_extract(ids.value, '$[1]'))
					 FROM json_each(?) ids JOIN sync_changes c ON c.audience_kind = 'household'
					  AND c.entity_id = ?`
				)
				.bind(JSON.stringify(Array.from({ length: 110 }, () => [uuidv7(), uuidv7()])), meal.id)
				.run();
			await pushOven({
				...first,
				notes: 'edited on the phone',
				updatedAt: minutesAgo(10)
			});
			await laptop.database.householdAppliances.put(oven(laptopMinutes, 'from the laptop'));

			laptop.traffic.pages = 0;
			await laptop.sync();
			expect(laptop.traffic.pages).toBeGreaterThan(1);
			await phone.sync();

			for (const device of [phone, laptop]) {
				await expect(device.database.householdAppliances.toArray()).resolves.toMatchObject([
					{ id: first.id, notes }
				]);
				await expect(unsent(device)).resolves.toBe(0);
			}
			await expect(
				d1.prepare('SELECT id, notes FROM household_appliances').all()
			).resolves.toMatchObject({ results: [{ id: first.id, notes }] });
		}
	);

	test.each([
		['newer', 300, 'disallowed'],
		['older', 700, null]
	] as const)(
		'an allergy noted offline that is %s than the deletion of an earlier one',
		async (_name, laptopMinutes, preference) => {
			const { phone, laptop } = await twoDevices();
			const flour = (minutes: number) => ({
				...stamped(minutesAgo(minutes)),
				workosUserId: alice.userId,
				foodId: 'flour',
				preference: 'disallowed' as const,
				reason: 'allergy'
			});
			const push = (entry: ReturnType<typeof flour>, at: `${string}Z`, deleted: boolean) =>
				pushUserSync(new D1UserSyncRepository(d1), alice.userId, {
					protocolVersion: 1,
					deviceId: uuidv7(),
					audience: { kind: 'user', id: alice.userId },
					baseCursor: null,
					mutations: [
						{
							schemaVersion: CURRENT_SCHEMA_VERSION,
							mutationId: uuidv7(),
							originDeviceId: uuidv7(),
							entityKind: 'userFoodPreference',
							entityId: entry.id,
							conflictGroups: ['row'],
							operation: deleted ? 'delete' : 'upsert',
							occurredAt: at,
							aggregate: { ...entry, updatedAt: at, deletedAt: deleted ? at : null }
						}
					]
				});
			const first = flour(900);
			await push(first, first.updatedAt, false);
			await push(first, minutesAgo(500), true);
			// Both devices hold the deletion, or the laptop has yet to hear of either.
			await phone.sync();
			await laptop.database.userFoodPreferences.put(flour(laptopMinutes));

			await laptop.sync();
			await phone.sync();

			const live = async (device: Device) =>
				(await device.database.userFoodPreferences.toArray())
					.filter(({ deletedAt }) => deletedAt === null)
					.map((row) => row.preference);
			for (const device of [phone, laptop]) {
				await expect(live(device)).resolves.toEqual(preference === null ? [] : [preference]);
				await expect(unsent(device)).resolves.toBe(0);
			}
		}
	);
});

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

describe('archives and shared devices', () => {
	test('export and import round-trip a following meal, its versions, and its pin', async () => {
		const aliceDevice = await openDevice(alice);
		const recipe = await saveRecipe(aliceDevice);
		const meal = await planRecipeAsMeal(aliceDevice.database, aliceDevice.context, recipe.id, {
			date: '2099-01-01'
		});
		await saveMealCheckIn(aliceDevice.database, aliceDevice.context, meal.id, {
			status: 'cooked',
			verdict: 'repeat'
		});
		await editRecipe(aliceDevice, recipe.id, 'Changed soup');
		await aliceDevice.database.households.put(familyKitchen);
		const archive = await decodePortableArchive(
			await exportPortableArchive(aliceDevice.database, alice.profileId)
		);

		const restored = await openDevice(alice);
		await restored.database.households.put(
			(await aliceDevice.database.households.get(householdId))!
		);
		await commitPortableImport(
			restored.database,
			await planPortableImport(restored.database, archive, alice.profileId)
		);

		// The meal still follows its recipe and shows the version its check-in pinned.
		expect(await titles(restored.database)).toEqual(new Map([[meal.id, 'Sunday soup']]));
		await expect(restored.database.recipeVersions.count()).resolves.toBe(2);
		await expect(restored.database.meals.get(meal.id)).resolves.toMatchObject({
			followsRecipe: true
		});
	});

	test('a checked-in meal of another member’s recipe, copied by an edit, exports without its pin', async () => {
		const aliceDevice = await openDevice(alice);
		const bobDevice = await openDevice(bob);
		const recipe = await saveRecipe(bobDevice);
		const meal = await planRecipeAsMeal(bobDevice.database, bobDevice.context, recipe.id, {
			date: '2099-01-01'
		});
		await bobDevice.sync();
		await aliceDevice.sync();
		const { checkIn } = await saveMealCheckIn(aliceDevice.database, aliceDevice.context, meal.id, {
			status: 'cooked',
			verdict: 'repeat'
		});
		await updateMealHeader(aliceDevice.database, aliceDevice.context, meal.id, {
			title: 'Alice’s soup',
			description: null,
			cookTimeMinutes: null
		});
		await aliceDevice.database.households.put(familyKitchen);
		const archive = await decodePortableArchive(
			await exportPortableArchive(aliceDevice.database, alice.profileId)
		);

		const restored = await openDevice(alice);
		await restored.database.households.put(
			(await aliceDevice.database.households.get(householdId))!
		);
		await commitPortableImport(
			restored.database,
			await planPortableImport(restored.database, archive, alice.profileId)
		);

		expect(await titles(restored.database)).toEqual(new Map([[meal.id, 'Alice’s soup']]));
		await expect(restored.database.mealCheckIns.get(checkIn.id)).resolves.toMatchObject({
			verdict: 'repeat',
			recipeVersionId: null
		});
	});

	test('a recovery export keeps another member’s following meal as the copy it shows', async () => {
		const aliceDevice = await openDevice(alice);
		const bobDevice = await openDevice(bob);
		const recipe = await saveRecipe(bobDevice);
		const meal = await planRecipeAsMeal(bobDevice.database, bobDevice.context, recipe.id, {
			date: '2099-01-01'
		});
		await bobDevice.sync();
		await aliceDevice.sync();
		await aliceDevice.database.households.put(familyKitchen);

		const recovery = await exportRecoveryArchives(aliceDevice.database);
		const archive = await decodePortableArchive(
			recovery.archives.find(({ workosUserId }) => workosUserId === alice.userId)!.blob
		);
		// Bob's recipe and versions stay out; the meal holds the content it showed.
		expect(archive.recipeVersions).toBeUndefined();
		const restored = await openDevice(alice);
		await restored.database.households.put(familyKitchen);
		await commitPortableImport(
			restored.database,
			await planPortableImport(restored.database, archive, alice.profileId)
		);

		expect(await titles(restored.database)).toEqual(new Map([[meal.id, 'Sunday soup']]));
	});

	test('a meal of a purged recipe restores from an export as the copy it shows', async () => {
		const aliceDevice = await openDevice(alice);
		await aliceDevice.database.households.put(familyKitchen);
		const recipe = await saveRecipe(aliceDevice);
		const meal = await planRecipeAsMeal(aliceDevice.database, aliceDevice.context, recipe.id, {
			date: '2099-01-01'
		});
		await permanentlyDeleteRecipe(aliceDevice.database, aliceDevice.recipeContext(), recipe.id);
		const archive = await decodePortableArchive(
			await exportPortableArchive(aliceDevice.database, alice.profileId)
		);

		const restored = await openDevice(alice);
		await restored.database.households.put(familyKitchen);
		await commitPortableImport(
			restored.database,
			await planPortableImport(restored.database, archive, alice.profileId)
		);

		expect(await titles(restored.database)).toEqual(new Map([[meal.id, 'Sunday soup']]));
	});

	test('a fork holds no recipes, so a meal still following one forks as the copy it shows', async () => {
		const device = await openDevice(alice);
		await device.database.households.put(familyKitchen);
		const recipe = await saveRecipe(device);
		const meal = await planRecipeAsMeal(device.database, device.context, recipe.id, {
			date: '2099-01-01'
		});
		const { checkIn } = await saveMealCheckIn(device.database, device.context, meal.id, {
			status: 'cooked',
			verdict: 'repeat'
		});
		// A snapshot whose meal still follows its recipe: its version was not here when it detached.
		await device.database.memberships.update(`membership_${alice.userId}`, {
			status: 'detached',
			detachedAt: joinedAt
		});

		const fork = await forkDetachedHouseholdSnapshot(device.database, {
			profileId: alice.profileId,
			householdId
		});

		const forked = await device.database.meals
			.where('householdId')
			.equals(fork.householdId)
			.toArray();
		expect(forked).toMatchObject([{ title: 'Sunday soup' }]);
		expect(forked[0]).not.toHaveProperty('followsRecipe', true);
		const forkedCheckIns = await device.database.mealCheckIns
			.filter(({ id }) => id !== checkIn.id && id !== undefined)
			.toArray();
		expect(forkedCheckIns).toMatchObject([{ verdict: 'repeat', recipeVersionId: null }]);
	});

	test('importing with Keep local leaves a kept recipe’s meals on the local content', async () => {
		const device = await openDevice(alice);
		await device.database.households.put(familyKitchen);
		const recipe = await saveRecipe(device);
		const meal = await planRecipeAsMeal(device.database, device.context, recipe.id, {
			date: '2099-01-01'
		});
		const exportArchive = async () =>
			decodePortableArchive(await exportPortableArchive(device.database, alice.profileId));
		const before = await exportArchive();
		await editRecipe(device, recipe.id, 'Archived replacement');
		const after = await exportArchive();
		const local = await openDevice(alice);
		await local.database.households.put(familyKitchen);
		await commitPortableImport(
			local.database,
			await planPortableImport(local.database, before, alice.profileId)
		);

		const draft = await planPortableImport(local.database, after, alice.profileId);
		await commitPortableImport(
			local.database,
			await planPortableImport(
				local.database,
				after,
				alice.profileId,
				bulkResolutions(draft.collisions, 'keep-local')
			)
		);

		await expect(local.database.recipes.get(recipe.id)).resolves.toMatchObject({
			title: 'Sunday soup'
		});
		expect(await titles(local.database)).toEqual(new Map([[meal.id, 'Sunday soup']]));
	});

	test('on a shared device, a departed owner’s later edits stay out of the household', async () => {
		const on = (date: string) => `${date}T10:00:00.000Z` as `${string}Z`;
		// Free use: Alice and Bob share one database, and Bob stays in the household.
		const device = await openDevice(alice);
		await openDevice(bob, device.database);
		const recipe = await saveRecipe(device, on('2026-08-21'));
		const meal = await planRecipeAsMeal(
			device.database,
			{ ...device.context, occurredAt: on('2026-08-22') },
			recipe.id,
			{ date: '2099-01-01' }
		);
		await detachHouseholdSnapshot(device.database, {
			profileId: alice.profileId,
			householdId,
			denialCode: 'membership_revoked',
			detachedAt: on('2026-08-23')
		});

		await editRecipe(device, recipe.id, 'Private after leaving', on('2026-08-24'));

		expect(await titles(device.database)).toEqual(new Map([[meal.id, 'Sunday soup']]));
	});

	test('a detached snapshot copies its meals on detach, and a fork or export keeps them', async () => {
		const on = (date: string) => `${date}T10:00:00.000Z` as `${string}Z`;
		const device = await openDevice(alice);
		await device.database.households.put(familyKitchen);
		const recipe = await saveRecipe(device, on('2026-08-21'));
		const meal = await planRecipeAsMeal(
			device.database,
			{ ...device.context, occurredAt: on('2026-08-22') },
			recipe.id,
			{ date: '2099-01-01' }
		);
		const pending = await device.database.outbox.count();
		await detachHouseholdSnapshot(device.database, {
			profileId: alice.profileId,
			householdId,
			denialCode: 'membership_revoked',
			detachedAt: on('2026-08-23')
		});
		// Copied locally only: a snapshot never uploads.
		await expect(device.database.meals.get(meal.id)).resolves.toMatchObject({
			title: 'Sunday soup'
		});
		await expect(device.database.outbox.count()).resolves.toBe(pending);
		await editRecipe(device, recipe.id, 'Private after leaving', on('2026-08-24'));
		const titlesIn = async (database: MaalDatabase, id: string) =>
			(await listHouseholdMeals(database, id)).map(({ title }) => title);
		expect(await titlesIn(device.database, householdId)).toEqual(['Sunday soup']);
		const archive = await decodePortableArchive(
			await exportPortableArchive(device.database, alice.profileId)
		);

		const fork = await forkDetachedHouseholdSnapshot(device.database, {
			profileId: alice.profileId,
			householdId
		});
		expect(await titlesIn(device.database, fork.householdId)).toEqual(['Sunday soup']);

		// A fresh device without the original household restores it as a new local household.
		const restored = await openDevice(alice);
		await restored.database.memberships.clear();
		await commitPortableImport(
			restored.database,
			await planPortableImport(restored.database, archive, alice.profileId)
		);
		const [restoredMeal] = await restored.database.meals.toArray();
		expect(await titlesIn(restored.database, restoredMeal!.householdId as string)).toEqual([
			'Sunday soup'
		]);
	});

	test('removing a profile keeps the versions that the remaining household’s meals follow', async () => {
		const device = await openDevice(alice);
		await openDevice(bob, device.database);
		// Free use: nothing reaches D1, so this device holds the only copy.
		const followed = await saveRecipe(device);
		const unplanned = await commitImportedRecipeCandidate(
			device.database,
			device.recipeContext(),
			candidateFromToolRecipe({ title: 'Private soup' })
		);
		const meal = await planRecipeAsMeal(device.database, device.context, followed.id, {
			date: '2099-01-01'
		});

		const removed = await removeProfileFromDevice(device.database, alice.profileId);

		expect(removed.retainedHouseholdIds).toEqual([householdId]);
		expect(await titles(device.database)).toEqual(new Map([[meal.id, 'Sunday soup']]));
		await expect(device.database.recipes.count()).resolves.toBe(0);
		await expect(
			device.database.recipeVersions.where('recipeId').equals(unplanned.id).count()
		).resolves.toBe(0);
	});
});
