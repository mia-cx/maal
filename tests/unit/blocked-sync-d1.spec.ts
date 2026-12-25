import 'fake-indexeddb/auto';

import { uuidv7 } from 'uuidv7';
import { describe, expect, test } from 'vitest';

import {
	deleteMeal,
	planRecipeAsMeal,
	saveMealCheckIn,
	updateMealHeader
} from '$lib/client/meals/index.js';
import {
	commitPortableImport,
	decodePortableArchive,
	exportPortableArchive,
	planPortableImport
} from '$lib/client/portability/index.js';
import { readUnseenRejections } from '$lib/client/sync/rejections.js';
import { submitCatalogRow, upsertTaxonomyRecord } from '$lib/client/taxonomy/commands.js';
import type { RecipeAggregate } from '$lib/domain/recipes/schema.js';
import { refuseCatalogWrite } from '$lib/server/sync/catalog.js';

import {
	alice,
	d1,
	householdId,
	joinedAt,
	openDevice,
	saveRecipe,
	type Device
} from './meal-recipe-test-helpers.js';

/** A household that Alice is in and that has no plan, so it never syncs. */
const HOME = 'org_home';

const inReview = {
	status: 'in_review',
	source: 'community',
	submittedByUserId: null,
	householdId: null,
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

const contextOf = ({ database, context }: Device) => ({
	database,
	authSlotId: context.authSlotId,
	originDeviceId: context.originDeviceId
});

/** Puts a food and its name on the device, as they came with a household or an import. */
const holdFood = async (
	{ database }: Device,
	id: string,
	alias: string,
	owner: { householdId?: string; submittedByUserId?: string }
) => {
	await database.foods.put({ ...inReview, ...owner, id, mergedIntoId: null });
	await database.foodAliases.put({
		...inReview,
		...owner,
		id: uuidv7(),
		foodId: id,
		alias,
		pluralAlias: null,
		locale: 'en',
		sourceDomain: null,
		defaultForLocale: true
	});
};

/** Alice's device, with a food that only her household without a plan knows. */
const deviceWithCrisp = async (database?: D1Database) => {
	const device = await openDevice(alice, undefined, database);
	const membership = (await device.database.memberships.toArray())[0]!;
	await device.database.memberships.put({
		...membership,
		membershipId: 'home_alice',
		householdId: HOME
	});
	const crisp = uuidv7();
	await holdFood(device, crisp, 'Peanut crisp', { householdId: HOME });
	return { device, crisp };
};

const avoid = (device: Device, foodId: string) =>
	upsertTaxonomyRecord(contextOf(device), 'userFoodPreference', {
		id: uuidv7(),
		workosUserId: alice.userId,
		foodId,
		preference: 'disallowed',
		reason: 'Allergy'
	});

const addName = (device: Device, foodId: string, alias: string) =>
	submitCatalogRow(contextOf(device), 'foodAlias', {
		submittedByUserId: alice.userId,
		foodId,
		alias,
		pluralAlias: null,
		locale: 'en',
		sourceDomain: null,
		defaultForLocale: false,
		defaultMeasureUnitId: null,
		defaultMeasureBaseUnitId: null
	});

/** Gives every line of a recipe or meal on the device this food. */
const linkTo = async (table: Device['database']['recipes'], id: string, foodId: string) => {
	const { ingredients } = (await table.get(id)) as unknown as RecipeAggregate;
	await table.update(id, { ingredients: ingredients.map((line) => ({ ...line, foodId })) });
};

/** Syncs a few times, as if the waits in between were over. */
const syncOften = async (device: Device, times = 4) => {
	for (let count = 0; count < times; count += 1) {
		await device.sync();
		await device.database.outbox.toCollection().modify({ nextAttemptAt: joinedAt });
		await device.database.backfillCheckpoints.toCollection().modify({ lastAttemptAt: joinedAt });
		await device.database.meta.bulkDelete(['backfillBudget', 'backfillWaiters']);
	}
};

const statuses = async ({ database }: Device, entityKind: string) =>
	(await database.outbox.toArray())
		.filter((row) => row.entityKind === entityKind)
		.map(({ status }) => status);

const inD1 = async (table: string, id: string) =>
	(await d1.prepare(`SELECT id FROM ${table} WHERE id = ?`).bind(id).first('id')) === id;

const avoided = async () =>
	(await d1.prepare('SELECT food_id, food_name, reason FROM user_food_preferences').all()).results;

describe('what the server doesn’t know', () => {
	test('a food someone can’t eat reaches it, and so does what comes after', async () => {
		const { device, crisp } = await deviceWithCrisp();
		await avoid(device, crisp);
		const recipe = await saveRecipe(device);

		await device.sync();

		await expect(avoided()).resolves.toEqual([
			{ food_id: crisp, food_name: 'Peanut crisp', reason: 'Allergy' }
		]);
		await expect(inD1('recipes', recipe.id)).resolves.toBe(true);
	});

	test('a choice of how a food is shown doesn’t hold up the allergy behind it', async () => {
		const { device, crisp } = await deviceWithCrisp();
		const [name] = await device.database.foodAliases.toArray();
		await upsertTaxonomyRecord(contextOf(device), 'userFoodDisplayPreference', {
			id: uuidv7(),
			workosUserId: alice.userId,
			foodId: crisp,
			locale: 'en',
			preferredFoodAliasId: name!.id,
			preferredMeasureUnitId: null,
			preferredMeasureBaseUnitId: null
		});
		await avoid(device, crisp);

		await device.sync();

		await expect(avoided()).resolves.toHaveLength(1);
		await expect(readUnseenRejections(device.database)).resolves.toEqual([]);
		await expect(statuses(device, 'userFoodDisplayPreference')).resolves.toEqual(['acknowledged']);
	});

	test('a restored backup goes up as a whole, with what someone can’t eat', async () => {
		const { device, crisp } = await deviceWithCrisp();
		await avoid(device, crisp);
		const recipe = await saveRecipe(device);
		const archive = await decodePortableArchive(
			await exportPortableArchive(device.database, alice.profileId)
		);
		const restored = await openDevice(alice);
		await commitPortableImport(
			restored.database,
			await planPortableImport(restored.database, archive, alice.profileId)
		);

		await syncOften(restored);

		await expect(avoided()).resolves.toEqual([
			{ food_id: crisp, food_name: 'Peanut crisp', reason: 'Allergy' }
		]);
		await expect(inD1('recipes', recipe.id)).resolves.toBe(true);
	});
});

describe('a record the server refuses', () => {
	test('stays on the device with a notice, and the others go up', async () => {
		const device = await openDevice(alice);
		// Someone else submitted this food and has deleted their account since.
		const gone = uuidv7();
		await holdFood(device, gone, 'Gone', { submittedByUserId: 'user_gone' });
		const name = await addName(device, gone, 'My name for it');
		const recipe = await saveRecipe(device);

		await device.sync();

		await expect(inD1('recipes', recipe.id)).resolves.toBe(true);
		await expect(statuses(device, 'foodAlias')).resolves.toEqual(['rejected']);
		await expect(readUnseenRejections(device.database)).resolves.toMatchObject([
			{ message: 'Your change to a food or unit wasn’t saved.' }
		]);
		await expect(device.database.foodAliases.get(name.id)).resolves.toMatchObject({
			alias: 'My name for it'
		});
	});

	test('says nothing about a food that another household keeps', async () => {
		await d1.batch([
			d1.prepare("INSERT INTO households (household_id, name) VALUES ('org_other', 'Other')"),
			d1.prepare(
				"INSERT INTO foods (id, source, household_id) VALUES ('theirs', 'community', 'org_other')"
			)
		]);
		const answerFor = (foodId: string) =>
			refuseCatalogWrite(
				d1,
				'foodAlias',
				{ scopeKind: 'user', scopeId: alice.userId },
				{
					...inReview,
					submittedByUserId: alice.userId,
					id: uuidv7(),
					foodId,
					alias: 'Mine',
					pluralAlias: null,
					locale: 'en',
					sourceDomain: null,
					defaultForLocale: false
				}
			);

		await expect(answerFor('theirs')).resolves.toBe('reference_missing');
		await expect(answerFor(uuidv7())).resolves.toBe('reference_missing');
	});

	test.each([
		['an outage', 'D1_ERROR: Network connection lost.', 'pending'],
		['a guard that failed', 'D1_ERROR: NOT NULL constraint failed: sync_changes.x', 'pending'],
		['a value D1 never takes', 'D1_ERROR: CHECK constraint failed: recipes_x', 'rejected']
	] as const)(
		'after %s is refused only when it can never be stored',
		async (_name, message, status) => {
			let failing = true;
			const database = new Proxy(d1, {
				get(target, key) {
					if (key === 'batch') {
						return async (statements: D1PreparedStatement[]) => {
							if (failing) throw new Error(message);
							return target.batch(statements);
						};
					}
					const value = Reflect.get(target, key);
					return typeof value === 'function' ? value.bind(target) : value;
				}
			});
			const { device, crisp } = await deviceWithCrisp(database);
			await avoid(device, crisp);

			await device.syncUser().catch(() => undefined);

			await expect(statuses(device, 'userFoodPreference')).resolves.toEqual([status]);
			failing = false;
			await device.database.outbox.toCollection().modify({ nextAttemptAt: joinedAt });
			await device.syncUser();
			await expect(avoided()).resolves.toHaveLength(status === 'pending' ? 1 : 0);
		}
	);
});

describe('a record that names what is still on its way', () => {
	test('waits for a food that goes up with the backfill, and holds up nothing', async () => {
		const device = await openDevice(alice);
		const own = uuidv7();
		await holdFood(device, own, 'Restored', { submittedByUserId: alice.userId });
		const name = await addName(device, own, 'Second name');
		const recipe = await saveRecipe(device);

		await device.syncUser();
		await expect(inD1('recipes', recipe.id)).resolves.toBe(true);
		await syncOften(device);

		await expect(inD1('foods', own)).resolves.toBe(true);
		await expect(inD1('food_aliases', name.id)).resolves.toBe(true);
		await expect(readUnseenRejections(device.database)).resolves.toEqual([]);
	});

	test('a recipe goes up without a link that never arrives, and keeps it here', async () => {
		const { device, crisp } = await deviceWithCrisp();
		const { id } = await saveRecipe(device);
		await linkTo(device.database.recipes, id, crisp);

		await syncOften(device);

		await expect(inD1('recipes', id)).resolves.toBe(true);
		await expect(
			d1.prepare('SELECT food_id FROM recipe_ingredients WHERE recipe_id = ?').bind(id).first()
		).resolves.toEqual({ food_id: null });
		await expect(device.database.recipes.get(id)).resolves.toMatchObject({
			ingredients: [{ foodId: crisp }]
		});
		await expect(readUnseenRejections(device.database)).resolves.toEqual([]);
	});

	const mealWithCrisp = async () => {
		const { device, crisp } = await deviceWithCrisp();
		const recipe = await saveRecipe(device);
		const planned = await planRecipeAsMeal(device.database, device.context, recipe.id, {
			date: '2099-01-01'
		});
		// An edit makes it a copy, with ingredients of its own.
		const meal = await updateMealHeader(device.database, device.context, planned.id, {
			title: 'Our soup',
			description: null,
			cookTimeMinutes: null
		});
		await linkTo(device.database.meals, meal.id, crisp);
		return { device, meal };
	};

	test('a check-in waits with its meal', async () => {
		const { device, meal } = await mealWithCrisp();
		const { checkIn } = await saveMealCheckIn(device.database, device.context, meal.id, {
			status: 'cooked',
			verdict: 'repeat'
		});

		await device.sync();
		await expect(statuses(device, 'meal_check_in')).resolves.toEqual(['pending']);
		await syncOften(device);

		await expect(inD1('meals', meal.id)).resolves.toBe(true);
		await expect(inD1('meal_check_ins', checkIn.id)).resolves.toBe(true);
		await expect(readUnseenRejections(device.database)).resolves.toEqual([]);
	});

	test('an edit that waited doesn’t bring a deleted meal back', async () => {
		const { device, meal } = await mealWithCrisp();
		await device.sync();
		await deleteMeal(device.database, device.context, meal.id);

		await syncOften(device);

		await expect(
			d1
				.prepare('SELECT 1 AS present FROM meals WHERE id = ? AND deleted_at IS NULL')
				.bind(meal.id)
				.first()
		).resolves.toBeNull();
		const other = await openDevice(alice);
		await other.sync();
		expect((await other.database.meals.toArray()).filter((row) => row.deletedAt === null)).toEqual(
			[]
		);
		expect(meal.householdId).toBe(householdId);
	});
});
