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
import { deleteRecipe, restoreRecipe } from '$lib/client/recipes/index.js';
import { MISSING_REFERENCE_TRIES } from '$lib/client/sync/outbox.js';
import { readUnseenRejections } from '$lib/client/sync/rejections.js';
import { submitCatalogRow, upsertTaxonomyRecord } from '$lib/client/taxonomy/commands.js';
import type { RecipeAggregate } from '$lib/domain/recipes/schema.js';
import { refuseCatalogWrite } from '$lib/server/sync/catalog.js';

import {
	alice,
	d1,
	editRecipe,
	familyKitchen,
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
		preference: 'disallowed'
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

const isLive = async (table: 'recipes' | 'meals', id: string) =>
	(await d1
		.prepare(`SELECT 1 FROM ${table} WHERE id = ? AND deleted_at IS NULL`)
		.bind(id)
		.first()) !== null;

const avoided = async () =>
	(await d1.prepare('SELECT food_id, food_name, preference FROM user_food_preferences').all())
		.results;

describe('what the server doesn’t know', () => {
	test('a food someone can’t eat reaches it, and so does what comes after', async () => {
		const { device, crisp } = await deviceWithCrisp();
		await avoid(device, crisp);
		const recipe = await saveRecipe(device);

		await device.sync();

		await expect(avoided()).resolves.toEqual([
			{ food_id: crisp, food_name: 'Peanut crisp', preference: 'disallowed' }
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
			{ food_id: crisp, food_name: 'Peanut crisp', preference: 'disallowed' }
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
		await expect(statuses(device, 'foodAlias')).resolves.toEqual(['pending']);
		await expect(readUnseenRejections(device.database)).resolves.toEqual([]);

		await syncOften(device, MISSING_REFERENCE_TRIES);
		await expect(statuses(device, 'foodAlias')).resolves.toEqual(['rejected']);
		await expect(readUnseenRejections(device.database)).resolves.toMatchObject([
			{ message: 'Your change to a food or unit wasn’t saved.' }
		]);
		await expect(device.database.foodAliases.get(name.id)).resolves.toMatchObject({
			alias: 'My name for it'
		});
	});

	test.each(['recipes', 'meals'] as const)(
		'one of the %s that is malformed doesn’t hold up a backfill',
		async (kind) => {
			const device = await openDevice(alice);
			const ids: string[] = [];
			for (let count = 0; count < 3; count += 1) {
				const recipe = await saveRecipe(device);
				const { id } =
					kind === 'recipes'
						? recipe
						: await planRecipeAsMeal(device.database, device.context, recipe.id, {
								date: '2099-01-01'
							});
				ids.push(id);
			}
			// Such as a field that a newer app has added.
			const clock = { occurredAt: joinedAt, originDeviceId: uuidv7(), mutationId: uuidv7() };
			await device.database[kind].update(ids[1]!, { conflictClocks: { unknown: clock } });
			await device.database.outbox.clear();

			await syncOften(device, 6);

			const stored = await Promise.all(ids.map((id) => inD1(kind, id)));
			expect(stored).toEqual([true, false, true]);
			await expect(readUnseenRejections(device.database)).resolves.toHaveLength(1);
			await expect(device.database[kind].get(ids[1]!)).resolves.toBeDefined();
		}
	);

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

	test('two foods merged into each other are refused in the end', async () => {
		const device = await openDevice(alice);
		const [one, two] = [uuidv7(), uuidv7()];
		await holdFood(device, one, 'One', { submittedByUserId: alice.userId });
		await holdFood(device, two, 'Two', { submittedByUserId: alice.userId });
		await device.database.foods.update(one, { mergedIntoId: two });
		await device.database.foods.update(two, { mergedIntoId: one });
		const pauses: number[] = [];

		await syncOften(device, 2);
		for (let count = 0; count < 2; count += 1) {
			await device.sync();
			const row = (await device.database.outbox.where('aggregateId').equals(one).first())!;
			pauses.push(Date.parse(row.nextAttemptAt) - Date.now());
			await syncOften(device, 5);
		}
		expect(pauses[1]).toBeGreaterThan(pauses[0]! * 2);
		await syncOften(device, 2 * MISSING_REFERENCE_TRIES);

		await expect(statuses(device, 'food')).resolves.toEqual(['rejected', 'rejected']);
		await expect(statuses(device, 'foodAlias')).resolves.toEqual(['rejected', 'rejected']);
		await expect(readUnseenRejections(device.database)).resolves.toHaveLength(4);
	});

	/** A meal that is a copy, with ingredients of its own that use this food. */
	const saveMealWith = async (device: Device, foodId: string) => {
		const recipe = await saveRecipe(device);
		const planned = await planRecipeAsMeal(device.database, device.context, recipe.id, {
			date: '2099-01-01'
		});
		const meal = await updateMealHeader(device.database, device.context, planned.id, {
			title: 'Our soup',
			description: null,
			cookTimeMinutes: null
		});
		await linkTo(device.database.meals, meal.id, foodId);
		return meal;
	};
	const foodsInD1 = async (kind: 'recipe' | 'meal', id: string) =>
		(
			await d1
				.prepare(`SELECT food_id FROM ${kind}_ingredients WHERE ${kind}_id = ?`)
				.bind(id)
				.all<{ food_id: string | null }>()
		).results.map(({ food_id }) => food_id);

	test('a recipe and a meal go up at once with a food that never syncs, and keep it', async () => {
		const { device, crisp: foodId } = await deviceWithCrisp();
		const recipe = await saveRecipe(device);
		await linkTo(device.database.recipes, recipe.id, foodId);
		const meal = await saveMealWith(device, foodId);

		await syncOften(device, 2);

		await expect(foodsInD1('recipe', recipe.id)).resolves.toEqual([foodId]);
		await expect(foodsInD1('meal', meal.id)).resolves.toEqual([foodId]);
		const other = await openDevice(alice);
		await other.sync();
		for (const { database } of [device, other]) {
			for (const record of [
				await database.recipes.get(recipe.id),
				await database.meals.get(meal.id)
			]) {
				expect(record).toMatchObject({ ingredients: [{ foodId, originalText: '800 g tomatoes' }] });
			}
		}
		await expect(readUnseenRejections(device.database)).resolves.toEqual([]);
	});

	test('an ID that nothing can have is refused, and a backup with it can be restored', async () => {
		const device = await openDevice(alice);
		const damaged = await saveRecipe(device);
		await linkTo(device.database.recipes, damaged.id, 'Not a food!');
		const meal = await saveMealWith(device, 'Not a food!');
		await upsertTaxonomyRecord(contextOf(device), 'userFoodDisplayPreference', {
			id: uuidv7(),
			workosUserId: alice.userId,
			foodId: 'flour',
			locale: 'en',
			preferredFoodAliasId: null,
			preferredMeasureUnitId: null,
			preferredMeasureBaseUnitId: null
		});
		await device.database.userFoodDisplayPreferences
			.toCollection()
			.modify({ foodId: 'Not a food!' });
		await saveRecipe(device);

		await syncOften(device, 2);

		await expect(inD1('recipes', damaged.id)).resolves.toBe(false);
		await expect(inD1('meals', meal.id)).resolves.toBe(false);
		await expect(d1.prepare('SELECT COUNT(*) AS n FROM recipes').first('n')).resolves.toBe(2);

		const archive = await decodePortableArchive(
			await exportPortableArchive(device.database, alice.profileId)
		);
		const restored = await openDevice(alice);
		await restored.database.households.put(familyKitchen);
		await commitPortableImport(
			restored.database,
			await planPortableImport(restored.database, archive, alice.profileId)
		);
		await expect(restored.database.recipes.get(damaged.id)).resolves.toMatchObject({
			ingredients: [{ foodId: null, originalText: '800 g tomatoes' }]
		});
		await expect(restored.database.userFoodDisplayPreferences.count()).resolves.toBe(0);
		await syncOften(restored);
		await expect(inD1('recipes', damaged.id)).resolves.toBe(true);
	});

	test('a recipe keeps its food when that arrives long after it', async () => {
		const device = await openDevice(alice);
		const { id } = await saveRecipe(device);
		const late = uuidv7();
		await linkTo(device.database.recipes, id, late);
		await syncOften(device);

		await submitCatalogRow(contextOf(device), 'food', {
			id: late,
			submittedByUserId: alice.userId,
			keptBy: householdId,
			mergedIntoId: null,
			defaultMeasureUnitId: null,
			defaultMeasureBaseUnitId: null
		});
		await syncOften(device);

		await expect(inD1('foods', late)).resolves.toBe(true);
		await expect(foodsInD1('recipe', id)).resolves.toEqual([late]);
	});

	test.each(['recipes', 'meals'] as const)(
		'big %s that wait go up a few at a time',
		async (kind) => {
			const { device, crisp } = await deviceWithCrisp();
			const ids: string[] = [];
			for (let count = 0; count < 6; count += 1) {
				const { id } =
					kind === 'meals' ? await saveMealWith(device, crisp) : await saveRecipe(device);
				await device.database[kind].update(id, { description: 'x'.repeat(200_000) });
				ids.push(id);
			}
			// Each came from a backfill batch of its own, and got no answer.
			const [any] = await device.database.outbox.toArray();
			await device.database.outbox.clear();
			for (const id of ids) {
				await device.database.outbox.add({
					...any!,
					mutationId: uuidv7(),
					scopeKind: kind === 'meals' ? 'household' : 'user',
					scopeId: kind === 'meals' ? householdId : alice.userId,
					entityKind: kind === 'meals' ? 'meal' : 'recipe',
					aggregateId: id,
					nextAttemptAt: joinedAt,
					backfill: true,
					backfillWaiting: true,
					backfillConflictGroups: ['header'],
					snapshot: await device.database[kind].get(id)
				});
			}
			await device.database.backfillCheckpoints.clear();

			await syncOften(device, 30);

			await expect(
				d1
					.prepare(`SELECT COUNT(*) AS stored FROM ${kind} WHERE length(description) > 1000`)
					.first()
			).resolves.toEqual({ stored: 6 });
		}
	);

	/** A meal that follows a recipe that D1 has yet to receive. */
	const mealBeforeItsRecipe = async () => {
		const device = await openDevice(alice);
		const recipe = await saveRecipe(device);
		const meal = await planRecipeAsMeal(device.database, device.context, recipe.id, {
			date: '2099-01-01'
		});
		return { device, meal };
	};

	test('a check-in waits with its meal', async () => {
		const { device, meal } = await mealBeforeItsRecipe();
		const { checkIn } = await saveMealCheckIn(device.database, device.context, meal.id, {
			status: 'skipped',
			verdict: 'neutral'
		});

		// The recipe takes longer than a record that misses something gets.
		for (let count = 0; count <= MISSING_REFERENCE_TRIES; count += 1) {
			await device.syncHousehold();
			await device.database.outbox.toCollection().modify({ nextAttemptAt: joinedAt });
		}
		await expect(statuses(device, 'meal_check_in')).resolves.toEqual(['pending']);
		await syncOften(device);

		await expect(inD1('meals', meal.id)).resolves.toBe(true);
		await expect(inD1('meal_check_ins', checkIn.id)).resolves.toBe(true);
		await expect(readUnseenRejections(device.database)).resolves.toEqual([]);
	});

	test('an edit that waited doesn’t bring a deleted meal back', async () => {
		const { device, meal } = await mealBeforeItsRecipe();
		await device.syncHousehold();
		await deleteMeal(device.database, device.context, meal.id);

		await syncOften(device);

		await expect(isLive('meals', meal.id)).resolves.toBe(false);
	});
});

describe('a backfill that waited', () => {
	const minutesAgo = (minutes: number) =>
		new Date(Date.now() - minutes * 60_000).toISOString() as `${string}Z`;

	/** A device whose backfill of what `prepare` makes fails. The server is back after that. */
	const deviceWithWaiting = async <A>(prepare: (device: Device) => Promise<A>) => {
		let failing = true;
		const database = new Proxy(d1, {
			get(target, key) {
				const value = Reflect.get(target, key);
				if (key === 'batch' && failing) {
					return async () => {
						throw new Error('D1_ERROR: Network connection lost.');
					};
				}
				return typeof value === 'function' ? value.bind(target) : value;
			}
		});
		const device = await openDevice(alice, undefined, database);
		const made = await prepare(device);
		// As after an import, nothing has a change of its own.
		await device.database.recipeVersions.clear();
		await device.database.outbox.clear();
		await device.syncUser().catch(() => undefined);
		const [row] = await device.database.outbox.toArray();
		expect(row).toMatchObject({ status: 'pending', backfill: true });
		failing = false;
		return { device, made };
	};
	const titleInD1 = (id: string) =>
		d1.prepare('SELECT title FROM recipes WHERE id = ?').bind(id).first('title');
	const lineInD1 = (id: string) =>
		d1
			.prepare('SELECT original_text FROM recipe_ingredients WHERE recipe_id = ?')
			.bind(id)
			.first('original_text');

	/** Another device that uploads its own, older version of the recipe. */
	const uploadOlder = async (recipe: RecipeAggregate) => {
		const laptop = await openDevice(alice);
		const clock = { occurredAt: minutesAgo(300), originDeviceId: uuidv7(), mutationId: uuidv7() };
		await laptop.database.recipes.put({
			...recipe,
			searchTokens: [...recipe.searchTokens],
			title: 'Old soup',
			ingredients: [{ ...recipe.ingredients[0]!, originalText: 'old tomatoes' }],
			updatedAt: clock.occurredAt,
			conflictClocks: Object.fromEntries(
				Object.keys(recipe.conflictClocks).map((group) => [group, clock])
			)
		});
		await syncOften(laptop, 2);
		await expect(titleInD1(recipe.id)).resolves.toBe('Old soup');
		return laptop;
	};

	test('still goes when another device uploaded an older version', async () => {
		const { device, made: recipe } = await deviceWithWaiting(saveRecipe);
		await uploadOlder(recipe);

		await syncOften(device);

		await expect(titleInD1(recipe.id)).resolves.toBe('Sunday soup');
		await expect(lineInD1(recipe.id)).resolves.toBe('800 g tomatoes');
		await expect(readUnseenRejections(device.database)).resolves.toEqual([]);
	});

	test('still brings what an own change since did not', async () => {
		const { device, made: recipe } = await deviceWithWaiting(saveRecipe);
		await uploadOlder(recipe);
		// These change only whether the recipe is deleted.
		await deleteRecipe(device.database, device.recipeContext(), recipe.id);
		await restoreRecipe(device.database, device.recipeContext(), recipe.id);

		await syncOften(device);

		await expect(isLive('recipes', recipe.id)).resolves.toBe(true);
		await expect(titleInD1(recipe.id)).resolves.toBe('Sunday soup');
		await expect(lineInD1(recipe.id)).resolves.toBe('800 g tomatoes');
		await expect(readUnseenRejections(device.database)).resolves.toEqual([]);
	});

	test('doesn’t put the old content back over an own change since', async () => {
		const { device, made: recipe } = await deviceWithWaiting(saveRecipe);
		await editRecipe(device, recipe.id, 'Monday soup');

		await syncOften(device);

		await expect(titleInD1(recipe.id)).resolves.toBe('Monday soup');
		await expect(lineInD1(recipe.id)).resolves.toBe('1 kg tomatoes');
		await expect(device.database.recipes.get(recipe.id)).resolves.toMatchObject({
			title: 'Monday soup',
			ingredients: [{ originalText: '1 kg tomatoes' }]
		});
		await expect(readUnseenRejections(device.database)).resolves.toEqual([]);
	});

	test('still goes when the record gave its place to one from another device', async () => {
		const crisp = uuidv7();
		const note = async (
			device: Device,
			preference: 'dislike' | 'disallowed',
			occurredAt: `${string}Z`
		) => {
			await holdFood(device, crisp, 'Crisp', { householdId });
			await upsertTaxonomyRecord({ ...contextOf(device), occurredAt }, 'userFoodPreference', {
				id: uuidv7(),
				workosUserId: alice.userId,
				foodId: crisp,
				preference
			});
		};
		const { device } = await deviceWithWaiting(async (phone) => {
			await note(phone, 'disallowed', minutesAgo(10));
			// The food itself is not what this is about.
			await phone.database.foods.clear();
			await phone.database.foodAliases.clear();
		});
		const laptop = await openDevice(alice);
		await note(laptop, 'dislike', minutesAgo(300));
		await laptop.syncUser();

		await syncOften(device);

		await expect(avoided()).resolves.toMatchObject([{ preference: 'disallowed' }]);
		await expect(readUnseenRejections(device.database)).resolves.toEqual([]);
	});

	test.each(['here', 'on another device'])(
		'doesn’t bring back a recipe that was deleted %s',
		async (where) => {
			const { device, made: recipe } = await deviceWithWaiting(saveRecipe);
			const other = where === 'here' ? device : await uploadOlder(recipe);
			await deleteRecipe(other.database, other.recipeContext(), recipe.id);
			await syncOften(other);

			await syncOften(device);

			await expect(isLive('recipes', recipe.id)).resolves.toBe(false);
			await expect(readUnseenRejections(device.database)).resolves.toEqual([]);
			for (const { database } of [device, await openDevice(alice)]) {
				const live = (await database.recipes.toArray()).filter((row) => !row.deletedAt);
				expect(live).toEqual([]);
			}
		}
	);
});
