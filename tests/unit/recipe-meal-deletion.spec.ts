import 'fake-indexeddb/auto';

import Dexie from 'dexie';
import { Schema } from 'effect';
import { uuidv7 } from 'uuidv7';
import { afterEach, describe, expect, test } from 'vitest';

import { MaalDatabase, openMaalDatabase } from '$lib/client/local/database.js';
import {
	deleteMeal,
	listHouseholdMeals,
	planRecipeAsMeal,
	runMealRetention,
	saveMealCheckIn,
	updateMealHeader,
	type MealCommandContext
} from '$lib/client/meals/index.js';
import { collectPortableArchive } from '$lib/client/portability/archive.js';
import {
	createRecipeAndPlanMeal,
	createRecipeFromEditor,
	deleteRecipe,
	permanentlyDeleteRecipe,
	restoreRecipe,
	runRecipeRetention,
	updateRecipeFromEditor,
	type RecipeCommandContext,
	type RecipeEditorPatch
} from '$lib/client/recipes/index.js';
import { detachHouseholdSnapshot } from '$lib/client/local/households.js';
import { finalizeProfileSignOut } from '$lib/client/local/profiles.js';
import { MealCheckInSchema, StoredMealSchema, isLiveMeal } from '$lib/domain/meals/schema.js';
import { StoredRecipeSchema, isRecipeAggregate } from '$lib/domain/recipes/schema.js';

import { joinHousehold, signIn } from '../fixtures/local-member.js';

const databases: MaalDatabase[] = [];
const openDatabase = async (): Promise<MaalDatabase> => {
	const database = await openMaalDatabase(`deletion-${crypto.randomUUID()}`);
	databases.push(database);
	await signIn(database);
	await database.memberships.put({
		membershipId: 'membership_alice',
		householdId: 'org_family',
		workosUserId: 'user_alice',
		roleSlug: 'admin',
		permissions: ['meals:read', 'meals:write'],
		status: 'active',
		directoryManaged: false,
		workosCreatedAt: at(1),
		lastVerifiedAt: at(1),
		updatedAt: at(1),
		source: 'workos',
		detachedAt: null,
		denialCode: null
	});
	return database;
};

afterEach(async () => {
	for (const database of databases) {
		const name = database.name;
		database.close();
		await Dexie.delete(name);
	}
	databases.length = 0;
});

const at = (day: number): `${string}Z` => `2026-08-${String(day).padStart(2, '0')}T10:00:00.000Z`;
const deviceId = uuidv7();
const recipeContext = (occurredAt = at(20)): RecipeCommandContext => ({
	authSlotId: 'slot-alice',
	ownerUserId: 'user_alice',
	originDeviceId: deviceId,
	occurredAt
});
const mealContext = (occurredAt = at(21)): MealCommandContext => ({
	authSlotId: 'slot-alice',
	householdId: 'org_family',
	reporterUserId: 'user_alice',
	originDeviceId: deviceId,
	occurredAt
});
const patch = (title: string): RecipeEditorPatch => ({
	title,
	description: null,
	imageUrl: null,
	sourceUrl: null,
	sourceSiteName: null,
	sourceAuthorName: null,
	sourcePublisherName: null,
	sourceIsBasedOnUrl: null,
	prepTimeMinutes: null,
	cookTimeMinutes: 20,
	yield: 2,
	ingredients: [{ id: null, amount: '2', unit: 'cups', item: 'rice' }],
	instructions: [{ id: null, position: 1, text: 'Boil.' }]
});

const enableHouseholdSync = (database: MaalDatabase) =>
	database.billingCapabilities.put({
		householdId: 'org_family',
		state: 'enabled',
		stripeStatus: 'active',
		subscriberUserId: 'user_alice',
		stripePriceId: 'price_test',
		currentPeriodEnd: '2027-12-01T00:00:00.000Z',
		interruptionStartedAt: null,
		graceUntil: null,
		validUntil: '2027-12-01T00:00:00.000Z',
		cancelAtPeriodEnd: false,
		stale: false,
		source: 'stripe-d1'
	});

const failMealWrites = (database: MaalDatabase) => {
	const fail = () => {
		throw new Error('meal write failed');
	};
	database.meals.hook('creating', fail);
	database.meals.hook('updating', fail);
};

/** Plans `recipeId` and edits the meal once, which makes it a meal copy (spec §5.3). */
const planMealCopy = async (database: MaalDatabase, recipeId: string, date: string) => {
	const planned = await planRecipeAsMeal(database, mealContext(), recipeId, { date });
	return updateMealHeader(database, mealContext(), planned.id, {
		title: planned.title,
		description: planned.description,
		cookTimeMinutes: planned.cookTimeMinutes
	});
};

const storedMeal = async (database: MaalDatabase, id: string) =>
	Schema.decodeUnknownSync(StoredMealSchema)(await database.meals.get(id));
const storedRecipe = async (database: MaalDatabase, id: string) =>
	Schema.decodeUnknownSync(StoredRecipeSchema)(await database.recipes.get(id));

describe('recipe deletion and meal provenance', () => {
	test('recoverable delete and restore keep meal provenance', async () => {
		const database = await openDatabase();
		const recipe = await createRecipeFromEditor(database, recipeContext(), patch('Stew'));
		const meal = await planRecipeAsMeal(database, mealContext(), recipe.id, { date: '2026-08-22' });

		await deleteRecipe(database, recipeContext(at(22)), recipe.id);
		await restoreRecipe(database, recipeContext(at(23)), recipe.id);

		const [after] = await listHouseholdMeals(database, 'org_family');
		expect(after?.id).toBe(meal.id);
		expect(after?.sourceRecipeId).toBe(recipe.id);
	});

	test('permanent delete purges and detaches live meal copies when a linked meal is already deleted', async () => {
		const database = await openDatabase();
		const recipe = await createRecipeFromEditor(database, recipeContext(), patch('Soup'));
		const kept = await planMealCopy(database, recipe.id, '2026-08-22');
		const removed = await planMealCopy(database, recipe.id, '2026-08-23');
		const following = await planRecipeAsMeal(database, mealContext(), recipe.id, {
			date: '2026-08-24'
		});
		await deleteMeal(database, mealContext(at(22)), removed.id);
		await deleteRecipe(database, recipeContext(at(23)), recipe.id);

		await permanentlyDeleteRecipe(database, recipeContext(at(24)), recipe.id);

		expect(isRecipeAggregate(await storedRecipe(database, recipe.id))).toBe(false);
		const live = new Map(
			(await listHouseholdMeals(database, 'org_family')).map((meal) => [meal.id, meal])
		);
		expect(live.get(kept.id)).toMatchObject({ sourceRecipeId: null, title: 'Soup' });
		// A recipe-following meal keeps its recipe and shows its version (spec §5.2).
		expect(live.get(following.id)).toMatchObject({ sourceRecipeId: recipe.id, title: 'Soup' });
		const purgeRows = await database.outbox
			.filter(({ occurredAt }) => occurredAt === at(24))
			.toArray();
		expect(
			purgeRows.map(({ scopeKind, entityKind, aggregateId }) => ({
				scopeKind,
				entityKind,
				aggregateId
			}))
		).toEqual([
			{ scopeKind: 'user', entityKind: 'recipe', aggregateId: recipe.id },
			{ scopeKind: 'household', entityKind: 'meal', aggregateId: kept.id }
		]);
	});

	test('someone who may only read the household still deletes their own recipe for good', async () => {
		const database = await openDatabase();
		const recipe = await createRecipeFromEditor(database, recipeContext(), patch('Soup'));
		const copy = await planMealCopy(database, recipe.id, '2026-08-22');
		await database.memberships.update('membership_alice', { permissions: ['meals:read'] });

		await permanentlyDeleteRecipe(database, recipeContext(at(24)), recipe.id);

		expect(isRecipeAggregate(await storedRecipe(database, recipe.id))).toBe(false);
		await expect(listHouseholdMeals(database, 'org_family')).resolves.toMatchObject([
			{ id: copy.id, title: 'Soup' }
		]);
	});

	test('permanent delete commits nothing when detaching a meal fails', async () => {
		const database = await openDatabase();
		const recipe = await createRecipeFromEditor(database, recipeContext(), patch('Dal'));
		const meal = await planMealCopy(database, recipe.id, '2026-08-22');
		const outboxBefore = await database.outbox.count();
		failMealWrites(database);

		await expect(
			permanentlyDeleteRecipe(database, recipeContext(at(24)), recipe.id)
		).rejects.toBeTruthy();

		expect(isRecipeAggregate(await storedRecipe(database, recipe.id))).toBe(true);
		expect(await storedMeal(database, meal.id)).toMatchObject({ sourceRecipeId: recipe.id });
		expect(await database.outbox.count()).toBe(outboxBefore);
	});

	test('retention purge of an expired recipe detaches its meals', async () => {
		const database = await openDatabase();
		const recipe = await createRecipeFromEditor(database, recipeContext(), patch('Curry'));
		const meal = await planMealCopy(database, recipe.id, '2026-08-22');
		await deleteRecipe(database, recipeContext('2026-08-22T00:00:00.000Z'), recipe.id);

		const result = await runRecipeRetention(
			database,
			recipeContext('2026-09-30T00:00:00.000Z'),
			'2026-09-30T00:00:00.000Z'
		);

		expect(result.purgedRecipeIds).toEqual([recipe.id]);
		expect(await storedMeal(database, meal.id)).toMatchObject({ sourceRecipeId: null });
	});

	test('retention keeps an expired recipe that is restored while it runs', async () => {
		const database = await openDatabase();
		const recipes = [
			await createRecipeFromEditor(database, recipeContext(), patch('Curry')),
			await createRecipeFromEditor(database, recipeContext(), patch('Stew'))
		];
		for (const { id } of recipes) await deleteRecipe(database, recipeContext(at(22)), id);
		// The other recipe is restored together with the first purge, so after both were selected.
		let restoredId: string | undefined;
		database.recipes.hook('updating', (_changes, purgedId) => {
			if (restoredId !== undefined) return;
			restoredId = recipes.find(({ id }) => id !== purgedId)!.id;
			void database.recipes.update(restoredId, { deletedAt: null });
		});

		const { purgedRecipeIds } = await runRecipeRetention(
			database,
			recipeContext('2026-09-30T00:00:00.000Z'),
			'2026-09-30T00:00:00.000Z'
		);

		expect(purgedRecipeIds).toEqual(recipes.map(({ id }) => id).filter((id) => id !== restoredId));
		expect(await storedRecipe(database, restoredId!)).toMatchObject({
			title: expect.any(String),
			deletedAt: null
		});
	});
});

describe('deletion boundaries', () => {
	describe('a detached household snapshot keeps its meals as they were', () => {
		// The snapshot never uploads, so no household change may be queued for it.
		const householdOutbox = (database: MaalDatabase) =>
			database.outbox.filter(({ scopeKind }) => scopeKind === 'household').count();
		const planInFormerHousehold = async () => {
			const database = await openDatabase();
			await database.profiles.put({
				profileId: 'profile_alice',
				workosUserId: 'user_alice',
				displayName: 'Alice',
				email: null,
				profilePictureUrl: null,
				locale: 'en-US',
				timezone: null,
				pinSalt: null,
				pinVerifier: null,
				lockPolicy: 'none',
				lastUsedAt: at(1),
				authState: 'authenticated'
			});
			await database.memberships.put({
				...(await database.memberships.get('membership_alice'))!,
				membershipId: 'membership_former',
				householdId: 'org_former'
			});
			const recipe = await createRecipeFromEditor(database, recipeContext(), patch('Soup'));
			const meal = await planRecipeAsMeal(
				database,
				{ ...mealContext(), householdId: 'org_former' },
				recipe.id,
				{ date: '2099-01-01' }
			);
			await detachHouseholdSnapshot(database, {
				profileId: 'profile_alice',
				householdId: 'org_former',
				denialCode: 'membership_required',
				detachedAt: at(22)
			});
			const outboxBefore = await householdOutbox(database);
			const formerMeals = async () =>
				(await listHouseholdMeals(database, 'org_former')).map(({ id, title }) => ({ id, title }));
			return { database, recipe, meal, outboxBefore, formerMeals };
		};

		test('when its recipe is edited', async () => {
			const { database, recipe, meal, outboxBefore, formerMeals } = await planInFormerHousehold();

			await updateRecipeFromEditor(database, recipeContext(at(24)), recipe.id, patch('Changed'));

			expect(await formerMeals()).toEqual([{ id: meal.id, title: 'Soup' }]);
			expect(await householdOutbox(database)).toBe(outboxBefore);
		});

		test('when its recipe is permanently deleted', async () => {
			const { database, recipe, meal, outboxBefore, formerMeals } = await planInFormerHousehold();

			await permanentlyDeleteRecipe(database, recipeContext(at(24)), recipe.id);

			expect(await formerMeals()).toEqual([{ id: meal.id, title: 'Soup' }]);
			expect(await householdOutbox(database)).toBe(outboxBefore);
		});
	});

	test("deleting a meal queues an outbox row for the deleter's own check-in only", async () => {
		const database = await openDatabase();
		const recipe = await createRecipeFromEditor(database, recipeContext(), patch('Soup'));
		const meal = await planRecipeAsMeal(database, mealContext(), recipe.id, { date: '2026-08-22' });
		const verdict = { status: 'cooked', verdict: 'repeat' } as const;
		const own = await saveMealCheckIn(database, mealContext(at(22)), meal.id, verdict);
		await signIn(database, 'slot-bob', 'user_bob');
		await joinHousehold(database, 'org_family', 'user_bob');
		const bobs = await saveMealCheckIn(
			database,
			{ ...mealContext(at(22)), authSlotId: 'slot-bob', reporterUserId: 'user_bob' },
			meal.id,
			verdict
		);

		await deleteMeal(database, mealContext(at(23)), meal.id);

		const rows = (
			await database.outbox.filter(({ occurredAt }) => occurredAt === at(23)).toArray()
		).toSorted((left, right) => left.entityKind.localeCompare(right.entityKind));
		expect(rows.map(({ entityKind, aggregateId }) => ({ entityKind, aggregateId }))).toEqual([
			{ entityKind: 'meal', aggregateId: meal.id },
			{ entityKind: 'meal_check_in', aggregateId: own.checkIn.id }
		]);
		const ownAfter = Schema.decodeUnknownSync(MealCheckInSchema)(
			await database.mealCheckIns.get(own.checkIn.id)
		);
		expect(ownAfter.mealId).toBeNull();
		expect(ownAfter.conflictClocks.response?.mutationId).toBe(rows[1]?.mutationId);
		const bobsAfter = Schema.decodeUnknownSync(MealCheckInSchema)(
			await database.mealCheckIns.get(bobs.checkIn.id)
		);
		expect(bobsAfter.mealId).toBeNull();
		expect(bobsAfter.conflictClocks.response).toEqual(bobs.checkIn.conflictClocks.response);
	});

	test('a deleted meal still awaiting acknowledgement is left out of the export', async () => {
		const database = await openDatabase();
		await enableHouseholdSync(database);
		await database.profiles.put({
			profileId: 'profile_alice',
			workosUserId: 'user_alice',
			displayName: 'Alice',
			email: 'alice@example.test',
			profilePictureUrl: null,
			locale: 'en-US',
			timezone: 'Europe/Amsterdam',
			pinSalt: null,
			pinVerifier: null,
			lockPolicy: 'none',
			lastUsedAt: at(1),
			authState: 'authenticated'
		});
		const recipe = await createRecipeFromEditor(database, recipeContext(), patch('Soup'));
		const kept = await planRecipeAsMeal(database, mealContext(), recipe.id, { date: '2026-08-22' });
		const removed = await planRecipeAsMeal(database, mealContext(), recipe.id, {
			date: '2026-08-23'
		});
		await deleteMeal(database, mealContext(at(22)), removed.id);

		const archive = await collectPortableArchive(database, 'profile_alice');

		expect(archive.meals.meals.map(({ id }) => id)).toEqual([kept.id]);
	});
});

describe('create recipe and plan meal', () => {
	test('creates the recipe and its planned meal in one gesture', async () => {
		const database = await openDatabase();

		const { recipe, meal } = await createRecipeAndPlanMeal(
			database,
			mealContext(at(21)),
			patch('Rice'),
			{ date: '2026-08-22', plannedYield: 3 }
		);

		expect(meal).toMatchObject({
			sourceRecipeId: recipe.id,
			title: 'Rice',
			date: '2026-08-22',
			plannedYield: 3
		});
		expect(
			(await database.outbox.toArray()).map(({ scopeKind, scopeId, entityKind }) => ({
				scopeKind,
				scopeId,
				entityKind
			}))
		).toEqual([
			{ scopeKind: 'user', scopeId: 'user_alice', entityKind: 'recipeVersion' },
			{ scopeKind: 'user', scopeId: 'user_alice', entityKind: 'recipe' },
			{ scopeKind: 'household', scopeId: 'org_family', entityKind: 'meal' }
		]);
	});

	test('leaves no recipe behind when planning the meal fails', async () => {
		const database = await openDatabase();
		failMealWrites(database);

		await expect(
			createRecipeAndPlanMeal(database, mealContext(), patch('Rice'), { date: '2026-08-22' })
		).rejects.toBeTruthy();

		expect(await database.recipes.count()).toBe(0);
		expect(await database.outbox.count()).toBe(0);
	});
});

describe('deleted meal content retention', () => {
	test('removes content at once when the household does not sync', async () => {
		const database = await openDatabase();
		const recipe = await createRecipeFromEditor(database, recipeContext(), patch('Soup'));
		const meal = await planRecipeAsMeal(database, mealContext(), recipe.id, { date: '2026-08-22' });

		await deleteMeal(database, mealContext(at(22)), meal.id);

		const stored = await storedMeal(database, meal.id);
		expect(isLiveMeal(stored)).toBe(false);
		expect(stored).toMatchObject({
			id: meal.id,
			householdId: 'org_family',
			deletedAt: at(22),
			purgedAt: at(22),
			retainUntil: '2027-08-22T10:00:00.000Z'
		});
		expect(await listHouseholdMeals(database, 'org_family')).toEqual([]);
	});

	test('removes content at once after the person whose grant synced it signs out', async () => {
		const database = await openDatabase();
		const profileId = uuidv7();
		await database.profiles.put({
			profileId,
			workosUserId: 'user_alice',
			displayName: 'Alice',
			email: 'alice@example.test',
			profilePictureUrl: null,
			locale: 'en-NL',
			timezone: null,
			pinSalt: null,
			pinVerifier: null,
			lockPolicy: 'none',
			lastUsedAt: at(1),
			authState: 'authenticated'
		});
		await database.authSlots.put({
			authSlotId: 'slot-alice',
			profileId,
			workosUserId: 'user_alice',
			sessionState: 'authenticated',
			planGrants: { org_family: 'personal' },
			lastRefreshedAt: at(1),
			lastVerifiedAt: at(1),
			nextRetryAt: null,
			retryCount: 0
		});
		const recipe = await createRecipeFromEditor(database, recipeContext(), patch('Soup'));
		const meal = await planRecipeAsMeal(database, mealContext(), recipe.id, { date: '2026-08-22' });

		await finalizeProfileSignOut(database, profileId);
		await deleteMeal(database, mealContext(at(22)), meal.id);

		expect(await storedMeal(database, meal.id)).toMatchObject({ purgedAt: at(22) });
	});

	test('keeps synced content until the deletion is acknowledged, then expires the tombstone after a year', async () => {
		const database = await openDatabase();
		await enableHouseholdSync(database);
		const recipe = await createRecipeFromEditor(database, recipeContext(), patch('Soup'));
		const meal = await planRecipeAsMeal(database, mealContext(), recipe.id, { date: '2026-08-22' });
		await deleteMeal(database, mealContext(at(22)), meal.id);

		const pending = await runMealRetention(database, at(23));
		expect(pending.purgedMealIds).toEqual([]);
		expect(await storedMeal(database, meal.id)).toMatchObject({
			deletedAt: at(22),
			followsRecipe: true,
			sourceRecipeId: recipe.id
		});

		await database.outbox.where('aggregateId').equals(meal.id).modify({ status: 'acknowledged' });
		const acknowledged = await runMealRetention(database, at(24));
		expect(acknowledged.purgedMealIds).toEqual([meal.id]);
		const tombstone = await storedMeal(database, meal.id);
		expect(isLiveMeal(tombstone)).toBe(false);
		expect(tombstone).toMatchObject({ purgedAt: at(24), retainUntil: '2027-08-24T10:00:00.000Z' });

		const early = await runMealRetention(database, '2027-08-23T10:00:00.000Z');
		expect(early.expiredTombstoneIds).toEqual([]);
		const expired = await runMealRetention(database, '2027-08-24T10:00:00.000Z');
		expect(expired.expiredTombstoneIds).toEqual([meal.id]);
		expect(await database.meals.get(meal.id)).toBeUndefined();
	});
});
