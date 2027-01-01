import 'fake-indexeddb/auto';

import Dexie from 'dexie';
import { Miniflare } from 'miniflare';
import { uuidv7 } from 'uuidv7';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { openMaalDatabase, type MaalDatabase } from '$lib/client/local/database.js';
import {
	applyHouseholdBootstrap,
	applyUserBootstrap,
	buildHouseholdSnapshotManifest,
	buildUserSnapshotManifest,
	createHouseholdSyncCoordinator,
	createUserSyncCoordinator,
	type HouseholdSyncTransport,
	type UserSyncEnvironment,
	type UserSyncTransport
} from '$lib/client/sync/index.js';
import { applyUserPullPage } from '$lib/client/sync/apply.js';
import { linkRecipeFoods } from '$lib/client/recipes/food-links.js';
import { createRecipeFromEditor } from '$lib/client/recipes/index.js';
import {
	addFood,
	saveHouseholdDisplayOverrides,
	upsertTaxonomyRecord,
	type TaxonomyDraft,
	type TaxonomyEditableRecordMap
} from '$lib/client/taxonomy/index.js';
import { CURRENT_PROTOCOL_VERSION } from '$lib/domain/contracts/versions.js';
import type { TaxonomyEditableEntityKind } from '$lib/domain/taxonomy/schema.js';
import { discoverActiveHouseholds } from '$lib/server/auth-slots/discovery.js';
import { readStoredMemberships } from '$lib/server/household-administration/memberships.js';
import { HouseholdAdministrationRepository } from '$lib/server/household-administration/repository.js';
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
import { readHouseholdCatalog } from '$lib/server/sync/catalog.js';
import { HOUSEHOLD_SYNC_ENTITY_DESCRIPTORS } from '$lib/sync/household-entities.js';
import { USER_SYNC_ENTITY_DESCRIPTORS } from '$lib/sync/user-entities.js';
import { joinHousehold, signIn } from '../fixtures/local-member.js';
import { commitBeforeBatch } from './d1-interleave.js';
import { D1_TEST_WORKER, applyD1Migrations, readD1MigrationFiles } from './d1-test-migrations.js';

const userId = 'user_alice';
const householdId = 'org_family';
const authSlotId = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const timestamp = '2026-08-21T12:00:00.000Z' as const;
const now = () => new Date(timestamp);
let miniflare: Miniflare;
let d1: D1Database;
const dexies: MaalDatabase[] = [];

beforeEach(async () => {
	vi.useFakeTimers({ toFake: ['Date'] });
	vi.setSystemTime(new Date(timestamp));
	miniflare = new Miniflare(D1_TEST_WORKER);
	d1 = await miniflare.getD1Database('DB');
	await applyD1Migrations(d1, await readD1MigrationFiles());
	await d1.prepare('INSERT INTO users (workos_user_id) VALUES (?)').bind(userId).run();
	await d1
		.prepare('INSERT INTO households (household_id, created_by_user_id) VALUES (?, ?)')
		.bind(householdId, userId)
		.run();
	await d1
		.prepare(
			`INSERT INTO foods (id, status, source, default_measure_unit_id, default_measure_base_unit_id)
			 VALUES ('tomatoes', 'in_production', 'ai', 'grams', 'grams')`
		)
		.run();
});

afterEach(async () => {
	for (const dexie of dexies) {
		dexie.close();
		await Dexie.delete(dexie.name);
	}
	dexies.length = 0;
	await miniflare.dispose();
	vi.useRealTimers();
});

const openDevice = async (): Promise<MaalDatabase> => {
	const dexie = await openMaalDatabase(`taxonomy-sync-${crypto.randomUUID()}`);
	dexies.push(dexie);
	await signIn(dexie, authSlotId, userId);
	await joinHousehold(dexie, householdId, userId);
	await dexie.foods.put({
		id: 'tomatoes',
		status: 'in_production',
		source: 'ai',
		submittedByUserId: null,
		householdId: null,
		correctsId: null,
		mergedIntoId: null,
		defaultMeasureUnitId: 'grams',
		defaultMeasureBaseUnitId: 'grams',
		schemaVersion: 1,
		revision: 1,
		createdAt: timestamp,
		updatedAt: timestamp,
		deletedAt: null,
		conflictClocks: {}
	});
	return dexie;
};

// Save-data skips backfill, so only the outbox rows the commands wrote reach D1.
const environment: UserSyncEnvironment = {
	isOnline: () => true,
	isVisible: () => true,
	isSaveDataEnabled: () => true,
	on: () => () => undefined
};

const userTransport = (repository: D1UserSyncRepository): UserSyncTransport => ({
	pull: (_slot, request) => pullUserSync(repository, userId, request),
	push: (_slot, request) => pushUserSync(repository, userId, request, now),
	bootstrap: (_slot, request) => bootstrapUserSync(repository, userId, request),
	backfill: (_slot, request) => backfillUserSync(repository, userId, request, now)
});

const householdTransport = (repository: D1HouseholdSyncRepository): HouseholdSyncTransport => ({
	pull: (_slot, request) => pullHouseholdSync(repository, householdId, request),
	push: (_slot, request) => pushHouseholdSync(repository, householdId, userId, request, now),
	bootstrap: (_slot, request) => bootstrapHouseholdSync(repository, householdId, request),
	backfill: (_slot, request) => backfillHouseholdSync(repository, householdId, userId, request, now)
});

const foodId = uuidv7();
const foodAliasId = uuidv7();
const unitId = uuidv7();
const unitAliasId = uuidv7();
const inReview = {
	status: 'in_review',
	source: 'community',
	submittedByUserId: userId,
	householdId: null,
	correctsId: null
} as const;

// Every nullable field is filled per kind, and each kind comes after the rows it refers to.
const drafts: {
	[K in TaxonomyEditableEntityKind]: TaxonomyDraft<TaxonomyEditableRecordMap[K]>;
} = {
	unit: {
		...inReview,
		id: unitId,
		baseUnitId: 'grams',
		toBaseFactor: 12.5,
		toBaseOffset: -0.5
	},
	unitAlias: {
		...inReview,
		id: unitAliasId,
		unitId,
		baseUnitId: 'grams',
		alias: 'house scoop',
		pluralAlias: 'house scoops',
		locale: 'en-NL',
		sourceDomain: 'recipes.example',
		defaultForLocale: false
	},
	food: {
		...inReview,
		id: foodId,
		defaultMeasureUnitId: 'kilograms',
		defaultMeasureBaseUnitId: 'grams',
		mergedIntoId: 'tomatoes'
	},
	foodAlias: {
		...inReview,
		id: foodAliasId,
		foodId,
		alias: 'pomodoro',
		pluralAlias: 'pomodori',
		locale: 'it-IT',
		sourceDomain: null,
		defaultForLocale: true,
		defaultMeasureUnitId: 'kilograms',
		defaultMeasureBaseUnitId: 'grams'
	},
	foodWeight: { ...inReview, id: uuidv7(), foodId, unitId: 'cups', grams: 180.5 },
	userFoodPreference: {
		id: uuidv7(),
		workosUserId: userId,
		foodId: 'tomatoes',
		preference: 'disallowed'
	},
	userFoodDisplayPreference: {
		id: uuidv7(),
		workosUserId: userId,
		foodId,
		locale: 'it-IT',
		preferredFoodAliasId: foodAliasId,
		preferredMeasureUnitId: 'kilograms',
		preferredMeasureBaseUnitId: 'grams'
	},
	householdFoodDisplayPreference: {
		id: uuidv7(),
		householdId,
		foodId,
		locale: 'nl-NL',
		preferredFoodAliasId: foodAliasId,
		preferredMeasureUnitId: 'kilograms',
		preferredMeasureBaseUnitId: 'grams'
	},
	userUnitDisplayPreference: {
		id: uuidv7(),
		workosUserId: userId,
		baseUnitId: 'grams',
		locale: 'en-NL',
		preferredUnitId: unitId,
		preferredUnitAliasId: unitAliasId
	},
	householdUnitDisplayPreference: {
		id: uuidv7(),
		householdId,
		baseUnitId: 'grams',
		locale: 'nl-NL',
		preferredUnitId: unitId,
		preferredUnitAliasId: unitAliasId
	}
};

const storeFor = (kind: TaxonomyEditableEntityKind): string =>
	kind in USER_SYNC_ENTITY_DESCRIPTORS
		? USER_SYNC_ENTITY_DESCRIPTORS[kind as keyof typeof USER_SYNC_ENTITY_DESCRIPTORS].store
		: HOUSEHOLD_SYNC_ENTITY_DESCRIPTORS[kind as keyof typeof HOUSEHOLD_SYNC_ENTITY_DESCRIPTORS]
				.store;

test('every editable taxonomy kind survives Dexie -> mutation -> D1 -> Dexie unchanged', async () => {
	const userRepository = new D1UserSyncRepository(d1);
	const householdRepository = new D1HouseholdSyncRepository(d1);

	const source = await openDevice();
	const context = { database: source, authSlotId, originDeviceId: uuidv7(), occurredAt: timestamp };
	const written = new Map<TaxonomyEditableEntityKind, { id: string }>();
	for (const kind of Object.keys(drafts) as TaxonomyEditableEntityKind[]) {
		written.set(kind, await upsertTaxonomyRecord(context, kind, drafts[kind] as never));
	}

	const userSync = createUserSyncCoordinator({
		database: source,
		authSlotId,
		workosUserId: userId,
		transport: userTransport(userRepository),
		environment,
		capabilityResolver: async () => ({ enabled: true, stale: false, householdId }),
		now
	});
	const householdSync = createHouseholdSyncCoordinator({
		database: source,
		authSlotId,
		workosUserId: userId,
		householdId,
		transport: householdTransport(householdRepository),
		environment,
		capabilityResolver: async () => ({
			enabled: true,
			stale: false,
			membershipActive: true,
			permissions: ['meals:read', 'meals:write', 'households:write']
		}),
		now
	});
	await expect(userSync.syncNow()).resolves.toBe('complete');
	await expect(householdSync.syncNow()).resolves.toBe('complete');
	const outbox = await source.outbox.toArray();
	expect(outbox).toHaveLength(written.size);
	expect(outbox.every(({ status }) => status === 'acknowledged')).toBe(true);

	// Bootstrap rebuilds aggregates from normalized D1 rows, not the change log.
	await d1.prepare('DELETE FROM sync_changes').run();
	const replica = await openDevice();
	const deviceId = uuidv7();
	await applyUserBootstrap(
		replica,
		{ authSlotId, workosUserId: userId },
		await bootstrapUserSync(userRepository, userId, {
			protocolVersion: CURRENT_PROTOCOL_VERSION,
			deviceId,
			audience: { kind: 'user', id: userId },
			manifest: await buildUserSnapshotManifest(replica, userId),
			afterEntityKey: null,
			limit: 100
		}),
		now()
	);
	await applyHouseholdBootstrap(
		replica,
		{ authSlotId, householdId },
		await bootstrapHouseholdSync(householdRepository, householdId, {
			protocolVersion: CURRENT_PROTOCOL_VERSION,
			deviceId,
			audience: { kind: 'household', id: householdId },
			manifest: await buildHouseholdSnapshotManifest(replica, householdId),
			afterEntityKey: null,
			limit: 100
		}),
		now()
	);

	for (const [kind, record] of written) {
		await expect(replica.table(storeFor(kind)).get(record.id), kind).resolves.toEqual(record);
	}
});

test('a food preference with a reason from an older app syncs, and nobody gets the reason back', async () => {
	const repository = new D1UserSyncRepository(d1);
	const deviceId = uuidv7();
	const id = uuidv7();
	const request = {
		protocolVersion: CURRENT_PROTOCOL_VERSION,
		deviceId,
		audience: { kind: 'user', id: userId }
	} as const;
	const { receipts } = await pushUserSync(
		repository,
		userId,
		{
			...request,
			baseCursor: null,
			mutations: [
				{
					schemaVersion: 1,
					mutationId: uuidv7(),
					originDeviceId: deviceId,
					entityKind: 'userFoodPreference',
					entityId: id,
					conflictGroups: ['row'],
					operation: 'upsert',
					occurredAt: timestamp,
					aggregate: {
						id,
						workosUserId: userId,
						foodId: 'tomatoes',
						preference: 'disallowed',
						reason: 'Allergy',
						schemaVersion: 1,
						revision: 0,
						createdAt: timestamp,
						updatedAt: timestamp,
						deletedAt: null,
						conflictClocks: {}
					}
				}
			]
		},
		now
	);
	expect(receipts).toMatchObject([{ status: 'accepted' }]);

	const pulled = await pullUserSync(repository, userId, { ...request, after: 0, limit: 100 });
	const started = await bootstrapUserSync(repository, userId, {
		...request,
		manifest: [],
		afterEntityKey: null,
		limit: 100
	});
	// An older app refuses the whole page when the field is missing, so it is there, and empty.
	const answer = { aggregate: { id, preference: 'disallowed', reason: null } };
	expect(pulled.changes).toMatchObject([answer]);
	expect(started.aggregates).toMatchObject([answer]);
	const { results } = await d1.prepare('SELECT payload FROM sync_changes').all();
	expect(JSON.stringify(results)).not.toMatch(/reason|Allergy/);

	const device = await openDevice();
	await applyUserPullPage(device, { authSlotId, workosUserId: userId }, pulled, now());
	const [stored] = await device.userFoodPreferences.toArray();
	expect(stored).toMatchObject({ id, preference: 'disallowed' });
	expect(stored).not.toHaveProperty('reason');
});

const addMember = (workosUserId: string, household: string) =>
	d1.batch([
		d1
			.prepare('INSERT INTO users (workos_user_id) VALUES (?) ON CONFLICT DO NOTHING')
			.bind(workosUserId),
		d1
			.prepare('INSERT INTO households (household_id) VALUES (?) ON CONFLICT DO NOTHING')
			.bind(household),
		d1
			.prepare(
				`INSERT INTO household_memberships
				 (membership_id, household_id, workos_user_id, role_slug, permissions, status,
				  workos_created_at, last_verified_at)
				 VALUES (?, ?, ?, 'member', '[]', 'active', ?, ?)`
			)
			.bind(`${household}:${workosUserId}`, household, workosUserId, timestamp, timestamp)
	]);

const identityMembership = (workosUserId: string, household: string) => ({
	id: `${household}:${workosUserId}`,
	householdId: household,
	workosUserId,
	roleSlug: 'member' as const,
	permissions: [],
	directoryManaged: false,
	createdAt: timestamp,
	updatedAt: timestamp
});

const pushFood = async (
	actorUserId: string,
	aggregate: Record<string, unknown>,
	database: D1Database = d1
) => {
	const deviceId = uuidv7();
	const { receipts } = await pushUserSync(
		new D1UserSyncRepository(database),
		actorUserId,
		{
			protocolVersion: CURRENT_PROTOCOL_VERSION,
			deviceId,
			audience: { kind: 'user', id: actorUserId },
			baseCursor: null,
			mutations: [
				{
					schemaVersion: 1,
					mutationId: uuidv7(),
					originDeviceId: deviceId,
					entityKind: 'food',
					entityId: String(aggregate.id),
					conflictGroups: ['row'],
					operation: 'upsert',
					occurredAt: timestamp,
					aggregate
				}
			]
		},
		now
	);
	return receipts[0];
};

const submittedFood = (submittedByUserId: string) => ({
	...drafts.food,
	id: uuidv7(),
	mergedIntoId: null,
	submittedByUserId,
	schemaVersion: 1,
	revision: 0,
	createdAt: timestamp,
	updatedAt: timestamp,
	deletedAt: null,
	conflictClocks: {}
});

const receivedFoodIds = async (household: string): Promise<string[]> => {
	const request = {
		protocolVersion: CURRENT_PROTOCOL_VERSION,
		deviceId: uuidv7(),
		audience: { kind: 'household' as const, id: household }
	};
	const repository = new D1HouseholdSyncRepository(d1);
	const pulled = await pullHouseholdSync(repository, household, {
		...request,
		after: 0,
		limit: 100
	});
	const first = await bootstrapHouseholdSync(repository, household, {
		...request,
		manifest: [],
		afterEntityKey: null,
		limit: 100
	});
	const foods = (changes: readonly { entityKind: string; entityId: string }[]) =>
		changes.filter(({ entityKind }) => entityKind === 'food').map(({ entityId }) => entityId);
	// A device that keeps up and one that starts fresh must see the same foods.
	expect(foods(pulled.changes).toSorted()).toEqual(foods(first.aggregates).toSorted());
	return foods(first.aggregates);
};

test('a food in review reaches the households of its submitter, and nobody else', async () => {
	await addMember(userId, householdId);
	await addMember('user_bob', householdId);
	await addMember('user_carol', 'org_strangers');
	const food = submittedFood(userId);

	await expect(pushFood(userId, food)).resolves.toMatchObject({ status: 'accepted' });

	await expect(receivedFoodIds(householdId)).resolves.toEqual([food.id]);
	await expect(receivedFoodIds('org_strangers')).resolves.toEqual([]);
});

test('a household its submitter leaves mid-push does not receive the food', async () => {
	await addMember('user_bob', householdId);
	const food = submittedFood('user_bob');
	let left = false;
	const leavingBeforeCommit = new Proxy(d1, {
		get: (target, property) => {
			if (property !== 'batch') {
				const value = Reflect.get(target, property);
				return typeof value === 'function' ? value.bind(target) : value;
			}
			return async (statements: D1PreparedStatement[]) => {
				if (!left) {
					left = true;
					await new HouseholdAdministrationRepository(target).markMembershipRevoked(
						`${householdId}:user_bob`,
						timestamp
					);
				}
				return target.batch(statements);
			};
		}
	});

	await expect(pushFood('user_bob', food, leavingBeforeCommit)).resolves.toMatchObject({
		status: 'accepted'
	});

	await expect(receivedFoodIds(householdId)).resolves.toEqual([]);
});

test('someone who joins a household brings the foods they have in review', async () => {
	await addMember('user_bob', 'org_bob');
	const food = submittedFood('user_bob');
	await pushFood('user_bob', food);
	await expect(receivedFoodIds(householdId)).resolves.toEqual([]);

	await new HouseholdAdministrationRepository(d1).projectMembership(
		identityMembership('user_bob', householdId),
		[],
		timestamp
	);

	await expect(receivedFoodIds(householdId)).resolves.toEqual([food.id]);
});

test.each([
	['before the answer is used', 'at the same time', timestamp],
	['before the answer is used', 'by a clock that runs behind', '2026-08-21T11:59:00.000Z'],
	['while it is stored', 'at the same time', timestamp],
	['while it is stored', 'by a clock that runs behind', '2026-08-21T11:59:00.000Z']
] as const)(
	'a sign-in answer from before someone left shares nothing, when they left %s, %s',
	async (moment, _clock, leftAt) => {
		await addMember('user_bob', 'org_bob');
		if (moment === 'before the answer is used') await addMember('user_bob', householdId);
		const asked = () => readStoredMemberships(d1, { workosUserId: 'user_bob' });
		const joinThenLeave = async () => {
			const administration = new HouseholdAdministrationRepository(d1);
			if (moment === 'while it is stored') {
				await administration.projectMembership(
					identityMembership('user_bob', householdId),
					[],
					leftAt
				);
			}
			await administration.markMembershipRevoked(`${householdId}:user_bob`, leftAt);
		};
		const signIn = async (before: Awaited<ReturnType<typeof asked>>, database = d1) =>
			discoverActiveHouseholds({
				database,
				workosUserId: 'user_bob',
				asked: before,
				liveMemberships: [
					{
						membershipId: `${householdId}:user_bob`,
						householdId,
						householdName: 'Family',
						roleSlug: 'member',
						permissions: []
					}
				],
				now: timestamp
			});
		const shared = () =>
			d1
				.prepare(
					`SELECT COUNT(*) AS count FROM sync_changes
					 WHERE audience_kind = 'household' AND audience_id = ? AND entity_kind = 'food'`
				)
				.bind(householdId)
				.first<number>('count');
		const status = () =>
			d1
				.prepare('SELECT status FROM household_memberships WHERE membership_id = ?')
				.bind(`${householdId}:user_bob`)
				.first('status');
		const before = await asked();
		if (moment === 'before the answer is used') await joinThenLeave();
		await pushFood('user_bob', submittedFood('user_bob'));

		// Nor does his device hear of the household again.
		await expect(
			signIn(before, moment === 'while it is stored' ? commitBeforeBatch(d1, joinThenLeave) : d1)
		).resolves.toEqual([]);

		// Joining for real shared it once, before he left.
		const once = moment === 'while it is stored' ? 1 : 0;
		await expect(shared()).resolves.toBe(once);
		await expect(status()).resolves.toBe('revoked');

		// An answer to a question asked after he left is newer, whatever the clocks say.
		await expect(signIn(await asked())).resolves.toMatchObject([{ household: { householdId } }]);
		await expect(status()).resolves.toBe('active');
		await expect(shared()).resolves.toBe(once + 1);
	}
);

test('someone who starts a second household brings the foods they have in review', async () => {
	await addMember(userId, householdId);
	const food = submittedFood(userId);
	await pushFood(userId, food);

	await new HouseholdAdministrationRepository(d1).projectCreatedHousehold({
		workosUserId: userId,
		householdId: 'org_second',
		membership: identityMembership(userId, 'org_second'),
		asked: [],
		settings: { name: 'Second', locale: 'en-US', timezone: null },
		now: timestamp
	});

	await expect(receivedFoodIds('org_second')).resolves.toEqual([food.id]);
});

test('one roster refresh can add someone with foods in review and remove someone else', async () => {
	await addMember(userId, householdId);
	await addMember('user_carol', householdId);
	await addMember('user_bob', 'org_bob');
	const food = submittedFood('user_bob');
	await pushFood('user_bob', food);

	await new HouseholdAdministrationRepository(d1).projectMemberships(
		[identityMembership(userId, householdId), identityMembership('user_bob', householdId)],
		await readStoredMemberships(d1, { householdId }),
		timestamp
	);

	const { results } = await d1
		.prepare(
			`SELECT workos_user_id FROM household_memberships
			 WHERE household_id = ? AND status = 'active' ORDER BY workos_user_id`
		)
		.bind(householdId)
		.all();
	expect(results).toEqual([{ workos_user_id: userId }, { workos_user_id: 'user_bob' }]);
	await expect(receivedFoodIds(householdId)).resolves.toEqual([food.id]);
});

test('a household keeps the names its meals and settings use, and no one else’s', async () => {
	await addMember(userId, householdId);
	await addMember('user_stranger', 'org_strangers');
	const unit = (id: string, submitter: string) =>
		d1
			.prepare(
				`INSERT INTO units (id, base_unit_id, to_base_factor, to_base_offset, status, source, submitted_by_user_id)
				 VALUES (?, 'grams', 30, 0, 'in_review', 'community', ?)`
			)
			.bind(id, submitter);
	const alias = (id: string, unitRef: string, submitter: string) =>
		d1
			.prepare(
				`INSERT INTO unit_aliases (id, unit_id, base_unit_id, alias, locale, default_for_locale, status, source, submitted_by_user_id)
				 VALUES (?, ?, 'grams', ?, 'en-US', 0, 'in_review', 'community', ?)`
			)
			.bind(id, unitRef, id, submitter);
	const line = (index: number, unitRef: string) =>
		d1
			.prepare(
				`INSERT INTO meal_ingredients (id, meal_id, line_index, original_text, source_food_label, unit_id, base_unit_id)
				 VALUES (?, 'meal', ?, 'flour', 'flour', ?, 'grams')`
			)
			.bind(`line_${index}`, index, unitRef);
	await d1.batch([
		// Someone who left: the household still uses their scoop, and prefers their name for grams.
		d1.prepare("INSERT INTO users (workos_user_id) VALUES ('user_left')"),
		unit('scoop', 'user_left'),
		alias('scoop name', 'scoop', 'user_left'),
		alias('preferred name', 'grams', 'user_left'),
		alias('unused name', 'grams', 'user_left'),
		// Someone who was never a member named the same units.
		alias('stranger scoop', 'scoop', 'user_stranger'),
		alias('stranger grams', 'grams', 'user_stranger'),
		d1
			.prepare("INSERT INTO meals (id, household_id, title, yield) VALUES ('meal', ?, 'Bread', 1)")
			.bind(householdId),
		line(0, 'grams'),
		line(1, 'scoop'),
		d1
			.prepare(
				`INSERT INTO household_unit_display_overrides
				 (id, household_id, base_unit_id, locale, preferred_unit_id, preferred_unit_alias_id)
				 VALUES ('preference', ?, 'grams', 'en-US', 'grams', 'preferred name')`
			)
			.bind(householdId)
	]);

	const received = await readHouseholdCatalog(d1, householdId);

	expect(received.map(({ entityId }) => entityId).toSorted()).toEqual([
		'preferred name',
		'scoop',
		'scoop name'
	]);
});

test('two devices that pick the same unit while apart both keep syncing', async () => {
	await addMember(userId, householdId);
	const userRepository = new D1UserSyncRepository(d1);
	const repository = new D1HouseholdSyncRepository(d1);
	const devices = await Promise.all([openDevice(), openDevice()]);
	const params = { workosUserId: userId, householdId, locale: 'en-US' };
	for (const database of devices) {
		await saveHouseholdDisplayOverrides(
			{ database, authSlotId, originDeviceId: uuidv7(), occurredAt: timestamp },
			params,
			{
				preferredMassUnit: 'kg',
				preferredVolumeUnit: 'ml',
				preferredTemperatureUnit: '°C',
				unitOverrides: [],
				ingredientOverrides: [
					{ baseFood: 'tomatoes', preferredFoodAlias: 'tomato', preferredMeasureUnit: 'grams' }
				]
			}
		);
	}

	for (const database of [...devices, devices[0]!]) {
		const shared = { database, authSlotId, workosUserId: userId, environment, now };
		await expect(
			createUserSyncCoordinator({
				...shared,
				transport: userTransport(userRepository),
				capabilityResolver: async () => ({ enabled: true, stale: false, householdId })
			}).syncNow()
		).resolves.toBe('complete');
		await expect(
			createHouseholdSyncCoordinator({
				...shared,
				householdId,
				transport: householdTransport(repository),
				capabilityResolver: async () => ({
					enabled: true,
					stale: false,
					membershipActive: true,
					permissions: ['meals:read', 'meals:write', 'households:write']
				})
			}).syncNow()
		).resolves.toBe('complete');
	}

	const saved = await Promise.all(
		devices.map((database) => database.householdUnitDisplayPreferences.orderBy('id').toArray())
	);
	expect(saved[0]).toHaveLength(3);
	expect(saved[1]).toEqual(saved[0]);
});

test('nobody can change a shared food, or approve their own, by pushing it', async () => {
	await addMember('user_bob', householdId);
	const food = submittedFood(userId);
	await pushFood(userId, food);
	const refused = { status: 'rejected', errorCode: 'catalog_row_not_editable' };

	await expect(
		pushFood('user_bob', { ...food, submittedByUserId: 'user_bob' })
	).resolves.toMatchObject(refused);
	await expect(pushFood(userId, { ...food, status: 'in_production' })).resolves.toMatchObject(
		refused
	);
	await expect(
		d1.prepare('SELECT status, submitted_by_user_id FROM foods WHERE id = ?').bind(food.id).first()
	).resolves.toEqual({ status: 'in_review', submitted_by_user_id: userId });
});

/** A catalog row that `household` keeps to itself. */
const kept = (aggregate: Record<string, unknown>, household = householdId) => ({
	schemaVersion: 1,
	revision: 0,
	createdAt: timestamp,
	updatedAt: timestamp,
	deletedAt: null,
	conflictClocks: {},
	...aggregate,
	id: uuidv7(),
	submittedByUserId: null,
	householdId: household
});

const pushToHousehold = async (
	entityKind: 'food' | 'foodAlias',
	aggregate: Record<string, unknown>,
	{ actorUserId = userId, household = householdId } = {}
) => {
	const deviceId = uuidv7();
	const { receipts } = await pushHouseholdSync(
		new D1HouseholdSyncRepository(d1),
		household,
		actorUserId,
		{
			protocolVersion: CURRENT_PROTOCOL_VERSION,
			deviceId,
			audience: { kind: 'household', id: household },
			baseCursor: null,
			mutations: [
				{
					schemaVersion: 1,
					mutationId: uuidv7(),
					originDeviceId: deviceId,
					entityKind,
					entityId: String(aggregate.id),
					conflictGroups: ['row'],
					operation: 'upsert',
					occurredAt: timestamp,
					aggregate
				}
			]
		},
		now
	);
	return receipts[0];
};

test('a food a household keeps reaches its members, and never another household or a joiner’s', async () => {
	await addMember(userId, householdId);
	await addMember('user_bob', householdId);
	await addMember(userId, 'org_second');
	const food = kept({ ...drafts.food, mergedIntoId: null });
	await expect(pushToHousehold('food', food)).resolves.toMatchObject({ status: 'accepted' });
	// A meal planned in the author's other household uses it.
	await d1.batch([
		d1.prepare(
			"INSERT INTO meals (id, household_id, title, yield) VALUES ('elsewhere', 'org_second', 'Soup', 1)"
		),
		d1
			.prepare(
				`INSERT INTO meal_ingredients (id, meal_id, line_index, original_text, source_food_label, food_id)
				 VALUES ('elsewhere line', 'elsewhere', 0, 'chili crisp', 'chili crisp', ?)`
			)
			.bind(food.id)
	]);

	await expect(receivedFoodIds(householdId)).resolves.toEqual([food.id]);
	await expect(receivedFoodIds('org_second')).resolves.toEqual([]);

	const administration = new HouseholdAdministrationRepository(d1);
	await addMember('user_carol', 'org_third');
	await administration.projectMembership(identityMembership(userId, 'org_third'), [], timestamp);
	await expect(receivedFoodIds('org_third')).resolves.toEqual([]);
	const personal = await bootstrapUserSync(new D1UserSyncRepository(d1), userId, {
		protocolVersion: CURRENT_PROTOCOL_VERSION,
		deviceId: uuidv7(),
		audience: { kind: 'user', id: userId },
		manifest: [],
		afterEntityKey: null,
		limit: 100
	});
	expect(personal.aggregates).toEqual([]);

	// It outlives its author's membership, and any other member can still change it.
	await administration.markMembershipRevoked(`${householdId}:${userId}`, timestamp);
	await expect(receivedFoodIds(householdId)).resolves.toEqual([food.id]);
	await expect(pushToHousehold('food', food, { actorUserId: 'user_bob' })).resolves.toMatchObject({
		status: 'accepted'
	});

	// Someone's own recipes bring the foods they use along, but not one their old household keeps.
	await d1.batch([
		d1
			.prepare("INSERT INTO recipes (id, owner_user_id, title) VALUES ('own', ?, 'Soup')")
			.bind(userId),
		d1
			.prepare(
				`INSERT INTO recipe_ingredients (id, recipe_id, line_index, original_text, source_food_label, food_id)
				 VALUES ('own line', 'own', 0, 'chili crisp', 'chili crisp', ?)`
			)
			.bind(food.id)
	]);
	await expect(readHouseholdCatalog(d1, 'org_second', userId)).resolves.toEqual([]);
});

test('a household’s own name for a shared food never reaches another household that uses the food', async () => {
	await addMember(userId, householdId);
	await addMember('user_carol', 'org_strangers');
	// Its submitter deleted their account, so neither the food nor the name has a submitter.
	await d1.batch([
		d1.prepare(
			"INSERT INTO foods (id, status, source) VALUES ('orphan', 'in_review', 'community')"
		),
		d1.prepare(
			"INSERT INTO meals (id, household_id, title, yield) VALUES ('meal', 'org_strangers', 'Soup', 1)"
		),
		d1.prepare(
			`INSERT INTO meal_ingredients (id, meal_id, line_index, original_text, source_food_label, food_id)
			 VALUES ('line', 'meal', 0, 'oil', 'oil', 'orphan')`
		)
	]);
	const noMeasure = { defaultMeasureUnitId: null, defaultMeasureBaseUnitId: null };
	const name = kept({ ...drafts.foodAlias, ...noMeasure, foodId: 'orphan', alias: 'Oma’s oil' });
	await expect(pushToHousehold('foodAlias', name)).resolves.toMatchObject({ status: 'accepted' });

	const received = await readHouseholdCatalog(d1, 'org_strangers');

	expect(received.map(({ entityId }) => entityId)).toEqual(['orphan']);
});

test('a household’s own food cannot be shared, claimed, or named by anyone outside it', async () => {
	await addMember(userId, householdId);
	await addMember(userId, 'org_second');
	const refused = { status: 'rejected', errorCode: 'catalog_row_not_editable' };
	const food = kept({ ...drafts.food, mergedIntoId: null });
	await pushToHousehold('food', food);

	// Its author cannot turn it into a shared row, and neither can their other household claim it.
	await expect(
		pushFood(userId, { ...food, householdId: null, submittedByUserId: userId })
	).resolves.toMatchObject(refused);
	await expect(
		pushToHousehold('food', { ...food, householdId: 'org_second' }, { household: 'org_second' })
	).resolves.toMatchObject(refused);
	// A name another household keeps would carry the food along. The answer is as for an unknown food.
	await expect(
		pushToHousehold('foodAlias', kept({ ...drafts.foodAlias, foodId: food.id }, 'org_second'), {
			household: 'org_second'
		})
	).resolves.toMatchObject({ status: 'rejected', errorCode: 'reference_missing' });
	await expect(
		d1.prepare('SELECT household_id FROM foods WHERE id = ?').bind(food.id).first()
	).resolves.toEqual({ household_id: householdId });
});

test('a recipe that uses a food of a household without sync syncs at once, link and all', async () => {
	const database = await openDevice();
	await joinHousehold(database, 'org_free', userId);
	const context = { database, authSlotId, originDeviceId: uuidv7(), occurredAt: timestamp };
	const food = await addFood(context, {
		name: 'chili crisp',
		locale: 'en-US',
		submittedByUserId: userId,
		keptBy: 'org_free'
	});
	const recipe = await createRecipeFromEditor(
		database,
		{ ...context, ownerUserId: userId },
		{
			title: 'Noodles',
			description: null,
			imageUrl: null,
			sourceUrl: null,
			sourceSiteName: null,
			sourceAuthorName: null,
			sourcePublisherName: null,
			sourceIsBasedOnUrl: null,
			prepTimeMinutes: null,
			cookTimeMinutes: null,
			yield: 2,
			ingredients: [
				{ id: null, amount: '1', unit: 'tbsp', item: 'chili crisp', foodId: food },
				{ id: null, amount: '200', unit: 'g', item: 'flour' },
				{ id: null, amount: '2', unit: 'tbsp', item: 'chili crisp' }
			],
			instructions: []
		}
	);
	// The one someone picked is in the save. The words of the others get their foods after it.
	expect(recipe.ingredients.map(({ foodId }) => foodId)).toEqual([food, null, null]);
	await linkRecipeFoods(database);
	const linked = [{ foodId: food }, { foodId: 'flour' }, { foodId: food }];
	await expect(database.recipes.get(recipe.id)).resolves.toMatchObject({ ingredients: linked });
	// As on a device that has yet to install the foods that ship.
	await database.foods.delete('flour');
	const sync = createUserSyncCoordinator({
		database,
		authSlotId,
		workosUserId: userId,
		transport: userTransport(new D1UserSyncRepository(d1)),
		environment,
		capabilityResolver: async () => ({ enabled: true, stale: false, householdId }),
		now: () => new Date(Date.parse(timestamp) + 60_000)
	});

	await expect(sync.syncNow()).resolves.toBe('complete');

	await expect(
		d1
			.prepare('SELECT original_text, food_id, unit_id FROM recipe_ingredients ORDER BY line_index')
			.all()
	).resolves.toMatchObject({
		results: [
			{ original_text: '1 tbsp chili crisp', food_id: food, unit_id: 'tablespoons' },
			{ original_text: '200 g flour', food_id: 'flour', unit_id: 'grams' },
			{ original_text: '2 tbsp chili crisp', food_id: food, unit_id: 'tablespoons' }
		]
	});
	// On this device, that household still sees its food.
	await expect(database.recipes.get(recipe.id)).resolves.toMatchObject({ ingredients: linked });
});
