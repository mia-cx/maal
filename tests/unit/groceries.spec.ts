import 'fake-indexeddb/auto';

import Dexie from 'dexie';
import { uuidv7 } from 'uuidv7';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import {
	buyRow,
	newItem,
	pantryChange,
	saveGroceries,
	type GroceryChange
} from '$lib/client/groceries/index.js';
import {
	DATABASE_STORES,
	getMaalDatabaseName,
	openMaalDatabase,
	type MaalDatabase
} from '$lib/client/local/database.js';
import {
	deleteLocalHousehold,
	detachHouseholdSnapshot,
	forkDetachedHouseholdSnapshot,
	listHouseholdsForProfile
} from '$lib/client/local/households.js';
import { removeProfileFromDevice } from '$lib/client/local/profiles.js';
import { exportRecoveryArchives } from '$lib/client/local/recovery-export.js';
import { deleteMeal, planRecipeAsMeal, setMealStatus } from '$lib/client/meals/index.js';
import {
	commitPortableImport,
	decodePortableArchive,
	exportPortableArchive,
	planPortableImport
} from '$lib/client/portability/index.js';
import { commitImportedRecipeCandidate } from '$lib/client/recipes/index.js';
import { submitCatalogRow } from '$lib/client/taxonomy/commands.js';
import { GROCERY_STORES } from '$lib/domain/groceries/schema.js';
import { householdPermissionValues } from '$lib/domain/household/contracts.js';
import { candidateFromToolRecipe } from '$lib/server/mcp/builders.js';

import { describeList, describePantry, listOf, range, today } from '../fixtures/grocery-list.js';

const FAMILY = 'org_family';
const started = '2026-08-01T08:00:00.000Z' as const;
const databases: MaalDatabase[] = [];

beforeEach(() => {
	vi.useFakeTimers({ now: new Date(`${today}T10:00:00.000Z`), toFake: ['Date'] });
});
afterEach(async () => {
	vi.useRealTimers();
	for (const database of databases.splice(0)) {
		database.close();
		await Dexie.delete(database.name);
	}
});

const openDatabase = async (): Promise<MaalDatabase> => {
	const database = await openMaalDatabase(`groceries-${crypto.randomUUID()}`);
	databases.push(database);
	return database;
};

/** Signs someone in on the device. */
const addPerson = async (database: MaalDatabase, name: string): Promise<string> => {
	const profileId = uuidv7();
	await database.profiles.put({
		profileId,
		workosUserId: `user_${name}`,
		displayName: name,
		email: null,
		profilePictureUrl: null,
		locale: 'en-GB',
		timezone: null,
		pinSalt: null,
		pinVerifier: null,
		lockPolicy: 'none',
		lastUsedAt: started,
		authState: 'authenticated'
	});
	await database.uiState.put({ key: 'activeProfileId', value: profileId });
	await database.authSlots.put({
		authSlotId: `slot-${name}`,
		profileId,
		workosUserId: `user_${name}`,
		sessionState: 'authenticated',
		lastRefreshedAt: started,
		lastVerifiedAt: started,
		nextRetryAt: null,
		retryCount: 0
	});
	return profileId;
};
const join = (database: MaalDatabase, name: string) =>
	database.memberships.put({
		membershipId: `membership_${name}`,
		householdId: FAMILY,
		workosUserId: `user_${name}`,
		roleSlug: 'admin',
		permissions: householdPermissionValues,
		status: 'active',
		directoryManaged: false,
		workosCreatedAt: started,
		lastVerifiedAt: started,
		updatedAt: started,
		detachedAt: null,
		denialCode: null,
		source: 'workos'
	});

/**
 * Alice's device after shopping: tomatoes bought for a soup, kitchen paper still to buy, a sauce that
 * only the household knows running low, and 2 kg of rice.
 */
const shoppedFor = async () => {
	const database = await openDatabase();
	const profileId = await addPerson(database, 'alice');
	await database.households.put({
		householdId: FAMILY,
		name: 'Family kitchen',
		locale: 'en-GB',
		timezone: null,
		weekStartsOn: 1,
		defaultPlannedYield: 4,
		preferredDinnerTime: null,
		stalenessThresholdMinutes: 180,
		createdByUserId: 'user_alice',
		deletionState: 'active',
		localOnly: false,
		schemaVersion: 1,
		revision: 1,
		createdAt: started,
		updatedAt: started,
		deletedAt: null,
		conflictClocks: {}
	});
	await join(database, 'alice');
	const actor = {
		authSlotId: 'slot-alice',
		originDeviceId: String((await database.meta.get('deviceId'))!.value)
	};
	const context = { ...actor, householdId: FAMILY };
	const recipe = await commitImportedRecipeCandidate(
		database,
		{ ...actor, ownerUserId: 'user_alice' },
		candidateFromToolRecipe({
			title: 'Soup',
			ingredients: ['800 g tomatoes'],
			instructions: ['Simmer.']
		})
	);
	await planRecipeAsMeal(database, { ...context, reporterUserId: 'user_alice' }, recipe.id, {
		date: range.end
	});
	const save = (changes: GroceryChange[]) => saveGroceries(database, context, changes);
	const [row] = await listOf(database, FAMILY);
	await save(await buyRow(database, context, row!));
	const sauce = await submitCatalogRow({ ...actor, database }, 'food', {
		submittedByUserId: 'user_alice',
		keptBy: FAMILY,
		defaultMeasureUnitId: null,
		defaultMeasureBaseUnitId: null,
		mergedIntoId: null
	});
	await save([
		newItem({ label: 'Kitchen paper' }),
		await pantryChange(database, context, sauce.id, { status: 'low', place: 'fridge' }),
		await pantryChange(database, context, 'rice', {
			quantity: 2,
			unitId: 'kilograms',
			countedAt: `${today}T10:00:00.000Z`
		})
	]);
	return { database, profileId, context, save, sauceId: sauce.id };
};
const LIST = ['bought tomatoes 800 grams', 'list', 'list Kitchen paper'];
const PANTRY = ['have pantry 2', 'low fridge'];

const expectSameKitchen = async (database: MaalDatabase, householdId: string) => {
	await expect(describeList(database, householdId)).resolves.toEqual(LIST);
	await expect(describePantry(database, householdId)).resolves.toEqual(PANTRY);
	// Every food at home is one that this household can still name.
	const items = await database.pantryItems.where('householdId').equals(householdId).toArray();
	const foods = await database.foods.bulkGet(items.map(({ foodId }) => foodId));
	expect(foods.map((food) => food?.householdId ?? null).toSorted()).toEqual(
		[householdId, null].toSorted()
	);
};
const rowsOf = async (database: MaalDatabase, householdId: string) =>
	(
		await Promise.all(
			GROCERY_STORES.map((store) =>
				database.table(store).where('householdId').equals(householdId).count()
			)
		)
	).reduce((total, count) => total + count, 0);

test('a device from before the grocery list gets one, with its household as it was', async () => {
	const environment = `groceries-${crypto.randomUUID()}`;
	const before = new Dexie(getMaalDatabaseName(environment));
	const stores = Object.entries(DATABASE_STORES).filter(
		([name]) => !GROCERY_STORES.some((store) => store === name)
	);
	before.version(3).stores(Object.fromEntries(stores));
	await before.table('meta').bulkPut([
		{ key: 'databaseVersion', value: 3, updatedAt: started },
		{ key: 'deviceId', value: uuidv7(), updatedAt: started }
	]);
	await before.table('households').put({ householdId: FAMILY, name: 'Family kitchen' });
	before.close();

	const database = await openMaalDatabase(environment);
	databases.push(database);
	await expect(database.households.count()).resolves.toBe(1);
	await expect(describeList(database, FAMILY)).resolves.toEqual([]);
	await expect(describePantry(database, FAMILY)).resolves.toEqual([]);
	await expect(rowsOf(database, FAMILY)).resolves.toBe(0);
});

describe('food for a meal that is dropped weeks after shopping', () => {
	const drops = {
		deleted: deleteMeal,
		skipped: (...args: Parameters<typeof deleteMeal>) => setMealStatus(...args, 'skipped')
	};
	test.each(Object.entries(drops))('stays in sight once the meal is %s', async (_name, drop) => {
		const { database, context } = await shoppedFor();
		await database.groceryMarks.toCollection().modify({ updatedAt: '2026-12-01T10:00:00.000Z' });
		const [meal] = await database.meals.toArray();
		await drop(database, { ...context, reporterUserId: 'user_alice' }, meal!.id);
		await expect(describeList(database, FAMILY)).resolves.toContain(
			'bought tomatoes 800 grams without a meal'
		);

		// Two weeks later nobody needs to hear about it anymore.
		await database.meals.toCollection().modify((stored) => {
			stored.updatedAt = '2026-12-10T10:00:00.000Z';
			if (stored.deletedAt) stored.deletedAt = '2026-12-10T10:00:00.000Z';
			stored.conflictClocks = {};
		});
		await expect(describeList(database, FAMILY)).resolves.toEqual(['list', 'list Kitchen paper']);
	});
});

describe('a backup', () => {
	const restore = async (blob: Blob, isMember: boolean) => {
		const database = await openDatabase();
		const profileId = await addPerson(database, 'alice');
		if (isMember) await join(database, 'alice');
		const archive = await decodePortableArchive(blob);
		const plan = await planPortableImport(database, archive, profileId);
		expect(plan.unresolvedCollisionIds).toEqual([]);
		await commitPortableImport(database, plan);
		const [household] = await database.households.toArray();
		return { database, profileId, archive, householdId: household!.householdId };
	};

	test.each([
		['the same household', true],
		['a household of its own, with new IDs', false]
	])('brings the list and what is at home into %s', async (_name, isMember) => {
		const { database, profileId } = await shoppedFor();
		const restored = await restore(await exportPortableArchive(database, profileId), isMember);
		expect(restored.householdId === FAMILY).toBe(isMember);
		await expectSameKitchen(restored.database, restored.householdId);

		// The same backup again finds everything in place.
		if (!isMember) return;
		const again = await planPortableImport(restored.database, restored.archive, restored.profileId);
		expect(again.collisions).toEqual([]);
		for (const store of GROCERY_STORES) expect(again.writes.get(store) ?? []).toEqual([]);
	});

	test('from the recovery screen has them too, without the damaged ones', async () => {
		const { database } = await shoppedFor();
		await database.table('groceryItems').put({ id: uuidv7(), householdId: FAMILY, label: 7 });
		const { archives, skipped } = await exportRecoveryArchives(database);
		expect(skipped).toMatchObject({ groceryItems: 1 });
		const restored = await restore(archives[0]!.blob, true);
		await expectSameKitchen(restored.database, FAMILY);
	});

	test('still works with one damaged record, and says so', async () => {
		const { database, profileId } = await shoppedFor();
		await database.table('groceryItems').put({ id: uuidv7(), householdId: FAMILY, label: 7 });
		const onLeftOut = vi.fn();
		const restored = await restore(
			await exportPortableArchive(database, profileId, { onLeftOut }),
			true
		);
		expect(onLeftOut).toHaveBeenCalledWith(1);
		await expectSameKitchen(restored.database, FAMILY);
	});
});

describe('someone who leaves the household', () => {
	const leave = (database: MaalDatabase, profileId: string) =>
		detachHouseholdSnapshot(database, {
			profileId,
			householdId: FAMILY,
			denialCode: 'left',
			detachedAt: `${today}T10:00:00.000Z`
		});

	test('keeps the list as it was, and nobody’s later change reaches it', async () => {
		const { database, context, save, sauceId } = await shoppedFor();
		const bob = await addPerson(database, 'bob');
		await join(database, 'bob');
		await leave(database, bob);

		const [copy] = (await listHouseholdsForProfile(database, bob)).filter(
			({ detached }) => detached
		);
		const copyId = copy!.household.householdId;
		expect(copyId).not.toBe(FAMILY);
		await save([await pantryChange(database, context, sauceId, { status: 'have' })]);
		await expectSameKitchen(database, copyId);

		await deleteLocalHousehold(database, { profileId: bob, householdId: copyId });
		await expect(rowsOf(database, copyId)).resolves.toBe(0);
		await expect(rowsOf(database, FAMILY)).resolves.toBe(4);
	});

	test('can go on with a copy of it', async () => {
		const { database, profileId } = await shoppedFor();
		await leave(database, profileId);
		const { householdId } = await forkDetachedHouseholdSnapshot(database, {
			profileId,
			householdId: FAMILY
		});
		await expectSameKitchen(database, householdId);
	});

	test('takes the household’s list off the device, but not a food that others have at home', async () => {
		const { database, context, save } = await shoppedFor();
		const bob = await addPerson(database, 'bob');
		const food = await submitCatalogRow({ ...context, authSlotId: 'slot-bob', database }, 'food', {
			submittedByUserId: 'user_bob',
			defaultMeasureUnitId: null,
			defaultMeasureBaseUnitId: null,
			mergedIntoId: null
		});
		await save([await pantryChange(database, context, food.id, {})]);
		await removeProfileFromDevice(database, bob);
		await expect(database.foods.get(food.id)).resolves.toBeDefined();

		const [alice] = await database.profiles.toArray();
		await removeProfileFromDevice(database, alice!.profileId);
		await expect(rowsOf(database, FAMILY)).resolves.toBe(0);
	});
});
