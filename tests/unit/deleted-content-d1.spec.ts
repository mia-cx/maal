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
	deleteRecipe,
	permanentlyDeleteRecipe,
	restoreRecipe,
	runRecipeRetention
} from '$lib/client/recipes/index.js';
import { readUnseenRejections } from '$lib/client/sync/rejections.js';
import { CURRENT_SCHEMA_VERSION } from '$lib/domain/contracts/versions.js';
import { runScheduledSyncRetention } from '$lib/server/maintenance/index.js';
import { D1HouseholdSyncRepository, pushHouseholdSync } from '$lib/server/sync/index.js';

import {
	alice,
	bob,
	d1,
	editRecipe,
	householdId,
	openDevice,
	rerunMigration,
	saveRecipe,
	titles,
	type Device
} from './meal-recipe-test-helpers.js';

const daysAgo = (days: number) =>
	new Date(Date.now() - days * 86_400_000).toISOString() as `${string}Z`;

/** The tables that hold `text` anywhere, in a column or inside JSON. */
const tablesWith = async (text: string): Promise<string[]> => {
	const { results } = await d1
		.prepare(
			`SELECT name FROM sqlite_schema WHERE type = 'table'
			 AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%'`
		)
		.all<{ name: string }>();
	const found: string[] = [];
	for (const { name } of results) {
		const rows = (await d1.prepare(`SELECT * FROM "${name}"`).all()).results;
		if (JSON.stringify(rows).includes(text)) found.push(name);
	}
	return found.sort();
};

/** Makes everything that is in D1 arrive some days earlier. */
const age = (days: number) =>
	d1.batch(
		[
			['sync_changes', 'received_at'],
			['sync_entity_versions', 'winning_received_at']
		].map(([table, column]) =>
			d1
				.prepare(`UPDATE ${table} SET ${column} = strftime('%Y-%m-%dT%H:%M:%fZ', ${column}, ?)`)
				.bind(`-${days} day`)
		)
	);

/** The nightly cleanup, some days after everything so far arrived. */
const nextNight = async (days = 1) => {
	await age(days);
	await runScheduledSyncRetention(d1);
};

/** A device with a cooked meal and Alice's check-in on it, all in D1. */
const checkedInMeal = async () => {
	const laptop = await openDevice(alice);
	const recipe = await saveRecipe(laptop);
	await laptop.syncUser();
	const meal = await planRecipeAsMeal(laptop.database, laptop.context, recipe.id, {
		date: '2026-01-01'
	});
	await saveMealCheckIn(laptop.database, laptop.context, meal.id, {
		status: 'cooked',
		verdict: 'avoid',
		cookTimeMinutes: 20,
		reason: 'Too much garlic for me'
	});
	await laptop.sync();
	const [checkIn] = await laptop.database.mealCheckIns.toArray();
	return { laptop, meal, checkIn: checkIn!, recipeId: recipe.id };
};

/** Sends a check-in as Alice's other device would. */
const sendCheckIn = async (checkIn: { id: string }, operation: 'upsert' | 'delete') =>
	(
		await pushHouseholdSync(new D1HouseholdSyncRepository(d1), householdId, alice.userId, {
			protocolVersion: 1,
			deviceId: uuidv7(),
			audience: { kind: 'household', id: householdId },
			baseCursor: null,
			mutations: [
				{
					schemaVersion: CURRENT_SCHEMA_VERSION,
					mutationId: uuidv7(),
					originDeviceId: uuidv7(),
					entityKind: 'meal_check_in',
					entityId: checkIn.id,
					conflictGroups: ['response'],
					operation,
					occurredAt: new Date().toISOString() as `${string}Z`,
					aggregate: checkIn
				}
			]
		})
	).receipts[0];

const deletedNow = <A extends object>(record: A) => ({
	...record,
	deletedAt: new Date().toISOString()
});

describe('what someone deletes for good', () => {
	test('stays off the server when a device comes back after weeks offline with the recipe', async () => {
		const laptop = await openDevice(alice);
		const binned = await saveRecipe(laptop, daysAgo(40));
		const edited = await saveRecipe(laptop, daysAgo(40));
		await laptop.sync();
		const phone = await openDevice(alice);
		await phone.sync();
		// The phone goes offline. It moves one recipe to the bin, and changes the other.
		await deleteRecipe(phone.database, phone.recipeContext(daysAgo(20)), binned.id);
		await editRecipe(phone, edited.id, 'Sunday soup with beans', daysAgo(20));
		for (const { id } of [binned, edited]) {
			await deleteRecipe(laptop.database, laptop.recipeContext(), id);
			await permanentlyDeleteRecipe(laptop.database, laptop.recipeContext(), id);
		}
		await laptop.sync();
		await nextNight();
		expect(await tablesWith('Sunday soup')).toEqual([]);

		await phone.sync();
		await nextNight();

		expect(await tablesWith('Sunday soup')).toEqual([]);
		await phone.sync();
		for (const { id } of [binned, edited]) {
			expect(await phone.database.recipes.get(id)).toHaveProperty('purgedAt');
		}
	});

	test('leaves the server once the last meal that shows it is deleted too', async () => {
		const laptop = await openDevice(alice);
		const other = await openDevice(bob);
		const recipe = await saveRecipe(laptop);
		await laptop.syncUser();
		const meal = await planRecipeAsMeal(laptop.database, laptop.context, recipe.id, {
			date: '2099-01-01'
		});
		await laptop.sync();
		await permanentlyDeleteRecipe(laptop.database, laptop.recipeContext(), recipe.id);
		await laptop.sync();
		await nextNight();
		await other.sync();
		expect(await titles(other.database)).toEqual(new Map([[meal.id, 'Sunday soup']]));
		expect(await tablesWith('Sunday soup')).toEqual(['recipe_versions', 'sync_changes']);

		await deleteMeal(laptop.database, laptop.context, meal.id);
		await laptop.sync();
		await nextNight();

		expect(await tablesWith('Sunday soup')).toEqual([]);
		await other.sync();
		expect(await titles(other.database)).toEqual(new Map());
	});

	test.each(['first', 'last'])(
		'leaves only the version a check-in names, when the recipe goes %s',
		async (recipeGoes) => {
			const { laptop, meal, recipeId } = await checkedInMeal();
			await editRecipe(laptop, recipeId, 'Bean stew');
			await laptop.sync();
			const deletions = [
				() => permanentlyDeleteRecipe(laptop.database, laptop.recipeContext(), recipeId),
				() => deleteMeal(laptop.database, laptop.context, meal.id)
			];
			if (recipeGoes === 'last') deletions.reverse();
			for (const remove of deletions) {
				await remove();
				await laptop.sync();
			}
			await nextNight();

			expect(await tablesWith('Bean stew')).toEqual([]);
			expect(await tablesWith('Sunday soup')).toEqual(['recipe_versions', 'sync_changes']);
			expect(
				await d1
					.prepare(
						`SELECT v.recipe ->> '$.title' AS title FROM meal_check_ins c
						 JOIN recipe_versions v ON v.id = c.recipe_version_id`
					)
					.first()
			).toEqual({ title: 'Sunday soup' });
		}
	);

	test('includes what a deleted check-in said', async () => {
		const { checkIn } = await checkedInMeal();
		await sendCheckIn(deletedNow(checkIn), 'delete');
		await nextNight();

		expect(await tablesWith('Too much garlic')).toEqual([]);
	});

	test('includes check-ins that were deleted before Maal emptied them', async () => {
		const { checkIn } = await checkedInMeal();
		await sendCheckIn(deletedNow(checkIn), 'delete');
		// The row and the change as they used to be stored.
		await d1.batch([
			d1.prepare(
				`UPDATE meal_check_ins SET reason = 'Too much garlic', verdict = 'avoid', recipe_version_id = 'pin'`
			),
			d1
				.prepare(
					`UPDATE sync_changes SET payload = json_set(payload, '$.payload.aggregate', json(?))
					 WHERE entity_kind = 'meal_check_in' AND operation = 'delete'`
				)
				.bind(JSON.stringify(deletedNow(checkIn)))
		]);

		await rerunMigration('0015_deleted_is_deleted.sql');
		await nextNight();

		expect(await tablesWith('Too much garlic')).toEqual([]);
		expect(
			await d1.prepare('SELECT verdict, recipe_version_id FROM meal_check_ins').first()
		).toEqual({ verdict: 'neutral', recipe_version_id: null });
		// A device that was offline can still read the deletion.
		const other = await openDevice(bob);
		await other.sync();
		expect(await other.database.mealCheckIns.get(checkIn.id)).toMatchObject({ reason: null });
	});

	test('does not get a check-in back when a device that missed its deletion deletes the meal', async () => {
		const { laptop, meal, checkIn } = await checkedInMeal();
		await sendCheckIn(deletedNow(checkIn), 'delete');

		await deleteMeal(laptop.database, laptop.context, meal.id);
		await laptop.sync();
		expect(await readUnseenRejections(laptop.database)).toEqual([]);
		// An older version of the app also sends the check-in, without its meal.
		expect(
			await sendCheckIn({ ...checkIn, mealId: null } as typeof checkIn, 'upsert')
		).toMatchObject({ status: 'rejected', errorCode: 'tombstoned_entity' });
		await nextNight();

		expect(await tablesWith('Too much garlic')).toEqual([]);
	});

	test('includes what it said before a recent edit brought it back', async () => {
		const laptop = await openDevice(alice);
		const { id } = await saveRecipe(laptop);
		await laptop.sync();
		const phone = await openDevice(alice);
		await phone.sync();
		await deleteRecipe(laptop.database, laptop.recipeContext(), id);
		await laptop.sync();
		await permanentlyDeleteRecipe(laptop.database, laptop.recipeContext(), id);
		await laptop.sync();
		await editRecipe(phone, id, 'Bean stew');
		await phone.sync();
		await nextNight();
		await nextNight();

		expect(await tablesWith('Sunday soup')).toEqual([]);
		await laptop.sync();
		expect(await laptop.database.recipes.get(id)).toMatchObject({ title: 'Bean stew' });
	});

	test('does not include a recipe in the bin, which still comes back whole', async () => {
		const laptop = await openDevice(alice);
		const recipe = await saveRecipe(laptop);
		await laptop.sync();
		await deleteRecipe(laptop.database, laptop.recipeContext(), recipe.id);
		await laptop.sync();
		await nextNight();

		const phone = await openDevice(alice);
		await phone.sync();
		await restoreRecipe(phone.database, phone.recipeContext(), recipe.id);
		await phone.sync();
		await laptop.sync();

		expect(await laptop.database.recipes.get(recipe.id)).toMatchObject({
			title: 'Sunday soup',
			deletedAt: null,
			ingredients: [{ originalText: '800 g tomatoes' }]
		});
	});
});

describe('a recipe that came back', () => {
	test('goes to the bin whole, also when only its old deletion is left in the log', async () => {
		const laptop = await openDevice(alice);
		const { id } = await saveRecipe(laptop);
		await laptop.sync();
		const phone = await openDevice(alice);
		await phone.sync();
		await permanentlyDeleteRecipe(laptop.database, laptop.recipeContext(), id);
		await laptop.sync();
		await editRecipe(phone, id, 'Bean stew');
		await phone.sync();
		await nextNight(100);

		await deleteRecipe(phone.database, phone.recipeContext(), id);
		await phone.sync();

		expect(
			await d1.prepare('SELECT title, deleted_at IS NOT NULL AS binned FROM recipes').first()
		).toEqual({ title: 'Bean stew', binned: 1 });
		await restoreRecipe(phone.database, phone.recipeContext(), id);
		await phone.sync();
		expect(await d1.prepare('SELECT title, deleted_at FROM recipes').first()).toEqual({
			title: 'Bean stew',
			deleted_at: null
		});
	});

	test('stays when another device empties its own old bin by itself', async () => {
		const laptop = await openDevice(alice);
		const { id } = await saveRecipe(laptop, daysAgo(60));
		await deleteRecipe(laptop.database, laptop.recipeContext(daysAgo(31)), id);
		await laptop.sync();
		const phone = await openDevice(alice);
		await phone.sync();
		await restoreRecipe(laptop.database, laptop.recipeContext(), id);
		await laptop.sync();

		const { purgedRecipeIds } = await runRecipeRetention(phone.database, phone.recipeContext());
		expect(purgedRecipeIds).toEqual([id]);
		await phone.sync();

		for (const device of [phone, laptop]) {
			await device.sync();
			expect(await device.database.recipes.get(id)).toMatchObject({
				title: 'Sunday soup',
				deletedAt: null
			});
		}
		// The bin still empties itself when the recipe is in it.
		await deleteRecipe(laptop.database, laptop.recipeContext(daysAgo(31)), id);
		await laptop.sync();
		await phone.sync();
		await runRecipeRetention(phone.database, phone.recipeContext());
		await phone.sync();
		expect(await d1.prepare('SELECT * FROM recipes').first()).toBeNull();
	});

	test('can be planned, when it was restored just after another device deleted it for good', async () => {
		const laptop = await openDevice(alice);
		const { id } = await saveRecipe(laptop);
		await deleteRecipe(laptop.database, laptop.recipeContext(), id);
		await laptop.sync();
		const phone = await openDevice(alice);
		await phone.sync();
		await permanentlyDeleteRecipe(laptop.database, laptop.recipeContext(), id);
		await laptop.sync();

		await restoreRecipe(phone.database, phone.recipeContext(), id);
		const meal = await planRecipeAsMeal(phone.database, phone.context, id, { date: '2099-01-01' });
		await phone.sync();

		const other = await openDevice(bob);
		await other.sync();
		expect(await titles(other.database)).toEqual(new Map([[meal.id, 'Sunday soup']]));
	});

	test('is planned as the library shows it, also after an old edit of it was refused', async () => {
		const laptop = await openDevice(alice);
		const { id } = await saveRecipe(laptop, daysAgo(40));
		await laptop.sync();
		const [phone, tablet] = [await openDevice(alice), await openDevice(alice)];
		await phone.sync();
		await deleteRecipe(laptop.database, laptop.recipeContext(), id);
		await laptop.sync();
		await tablet.sync();
		await permanentlyDeleteRecipe(laptop.database, laptop.recipeContext(), id);
		await laptop.sync();
		await editRecipe(phone, id, 'Old bean stew', daysAgo(20));
		await phone.sync();

		await restoreRecipe(tablet.database, tablet.recipeContext(), id);
		await tablet.sync();
		for (const device of [tablet, phone]) {
			await device.sync();
			const meal = await planRecipeAsMeal(device.database, device.context, id, {
				date: '2099-01-01'
			});
			expect(await device.database.recipes.get(id)).toMatchObject({ title: 'Sunday soup' });
			expect((await titles(device.database)).get(meal.id)).toBe('Sunday soup');
		}
		await nextNight();
		await nextNight();
		expect(await tablesWith('Old bean stew')).toEqual([]);
	});

	test('takes a check-in that names a version the deletion destroyed', async () => {
		const laptop = await openDevice(alice);
		const { id } = await saveRecipe(laptop, daysAgo(40));
		await deleteRecipe(laptop.database, laptop.recipeContext(), id);
		await laptop.sync();
		const phone = await openDevice(alice);
		await phone.sync();
		await permanentlyDeleteRecipe(laptop.database, laptop.recipeContext(), id);
		await laptop.sync();

		await restoreRecipe(phone.database, phone.recipeContext(), id);
		const meal = await planRecipeAsMeal(phone.database, phone.context, id, {
			date: new Date().toISOString().slice(0, 10)
		});
		await saveMealCheckIn(phone.database, phone.context, meal.id, {
			status: 'cooked',
			verdict: 'repeat',
			reason: 'Lovely'
		});
		await phone.sync();

		expect(
			await d1.prepare('SELECT reason, recipe_version_id FROM meal_check_ins').first()
		).toEqual({ reason: 'Lovely', recipe_version_id: null });
		expect((await titles(phone.database)).get(meal.id)).toBe('Sunday soup');
	});
});

describe('a device that empties its bin by itself after a long time', () => {
	const nameMeal = (device: Device, mealId: string, title: string) =>
		updateMealHeader(device.database, device.context, mealId, {
			title,
			description: null,
			cookTimeMinutes: null
		});

	/** A recipe in the bin on both devices for 31 days, with two meals that hold a copy of it. */
	const binWithMeals = async () => {
		const laptop = await openDevice(alice);
		const { id } = await saveRecipe(laptop, daysAgo(60));
		await laptop.syncUser();
		const [dinner, lunch] = [
			await planRecipeAsMeal(laptop.database, laptop.context, id, { date: '2099-01-01' }),
			await planRecipeAsMeal(laptop.database, laptop.context, id, { date: '2099-01-02' })
		];
		for (const meal of [dinner, lunch]) await nameMeal(laptop, meal.id, 'Sup');
		await deleteRecipe(laptop.database, laptop.recipeContext(daysAgo(31)), id);
		await laptop.sync();
		const phone = await openDevice(alice);
		await phone.sync();
		return { laptop, phone, id, dinner, lunch };
	};

	test.each(['accepted', 'refused'])(
		'changes no meal made from the recipe, when D1 %s it',
		async (answer) => {
			const { laptop, phone, id, dinner, lunch } = await binWithMeals();
			if (answer === 'refused') {
				await restoreRecipe(laptop.database, laptop.recipeContext(), id);
			}
			await nameMeal(laptop, dinner.id, 'Soup');
			await deleteMeal(laptop.database, laptop.context, lunch.id);
			await laptop.sync();

			await runRecipeRetention(phone.database, phone.recipeContext());
			await phone.sync();

			expect((await d1.prepare('SELECT id, title FROM meals').all()).results).toEqual([
				{ id: dinner.id, title: 'Soup' }
			]);
			const recipe = await d1.prepare('SELECT deleted_at FROM recipes').first();
			expect(recipe).toEqual(answer === 'refused' ? { deleted_at: null } : null);
			for (const device of [phone, laptop]) {
				await device.sync();
				expect(await titles(device.database)).toEqual(new Map([[dinner.id, 'Soup']]));
			}
		}
	);

	test('shows what D1 has when that refuses a change, also after 100 days away', async () => {
		const laptop = await openDevice(alice);
		const binned = await saveRecipe(laptop, daysAgo(140));
		const edited = await saveRecipe(laptop, daysAgo(140));
		await deleteRecipe(laptop.database, laptop.recipeContext(daysAgo(110)), binned.id);
		await laptop.sync();
		const phone = await openDevice(alice);
		await phone.sync();
		await editRecipe(phone, edited.id, 'Old bean stew', daysAgo(105));
		await restoreRecipe(laptop.database, laptop.recipeContext(daysAgo(101)), binned.id);
		await permanentlyDeleteRecipe(laptop.database, laptop.recipeContext(daysAgo(101)), edited.id);
		await laptop.sync();
		await nextNight(100);

		await runRecipeRetention(phone.database, phone.recipeContext());
		await phone.sync();

		expect(await phone.database.recipes.get(binned.id)).toMatchObject({
			title: 'Sunday soup',
			deletedAt: null
		});
		expect(await phone.database.recipes.get(edited.id)).toHaveProperty('purgedAt');
	});

	test('deletes a recipe that it put in the bin offline, unless someone used it since', async () => {
		const laptop = await openDevice(alice);
		const forgotten = await saveRecipe(laptop, daysAgo(60));
		const changed = await saveRecipe(laptop, daysAgo(60));
		await laptop.sync();
		const phone = await openDevice(alice);
		await phone.sync();
		await age(60);
		for (const { id } of [forgotten, changed]) {
			await deleteRecipe(phone.database, phone.recipeContext(daysAgo(40)), id);
		}
		await editRecipe(laptop, changed.id, 'Bean stew', daysAgo(10));
		await laptop.sync();

		await runRecipeRetention(phone.database, phone.recipeContext());
		await phone.sync();
		await laptop.sync();

		for (const device of [phone, laptop]) {
			expect(await device.database.recipes.get(forgotten.id)).toHaveProperty('purgedAt');
			expect(await device.database.recipes.get(changed.id)).toMatchObject({
				title: 'Bean stew',
				deletedAt: null
			});
		}
	});

	test('deletes a recipe that was restored long before it went in the bin offline', async () => {
		const phone = await openDevice(alice);
		const { id } = await saveRecipe(phone, daysAgo(90));
		await deleteRecipe(phone.database, phone.recipeContext(daysAgo(80)), id);
		await phone.sync();
		await restoreRecipe(phone.database, phone.recipeContext(daysAgo(70)), id);
		await phone.sync();
		await age(70);
		await deleteRecipe(phone.database, phone.recipeContext(daysAgo(40)), id);

		await runRecipeRetention(phone.database, phone.recipeContext());
		await phone.sync();

		expect(await d1.prepare('SELECT * FROM recipes').first()).toBeNull();
		expect(await phone.database.recipes.get(id)).toHaveProperty('purgedAt');
	});
});

describe('a meal planned offline from a recipe that is then deleted for good', () => {
	test.each(['the same device', 'another device'])(
		'reaches the household with its answer, when %s deleted the recipe',
		async (where) => {
			const phone = await openDevice(alice);
			const { id } = await saveRecipe(phone);
			await phone.sync();
			const laptop = await openDevice(alice);
			await laptop.sync();
			const meal = await planRecipeAsMeal(phone.database, phone.context, id, {
				date: '2026-01-01'
			});
			await saveMealCheckIn(phone.database, phone.context, meal.id, {
				status: 'cooked',
				verdict: 'repeat',
				reason: 'Lovely'
			});
			const deleter = where === 'another device' ? laptop : phone;
			await permanentlyDeleteRecipe(deleter.database, deleter.recipeContext(), id);
			await deleter.sync();

			await phone.sync();
			// The check-in waited for its meal, and has its turn a moment later.
			await phone.database.outbox
				.filter(({ status }) => status === 'pending')
				.modify({ nextAttemptAt: daysAgo(1) });
			await phone.sync();

			expect(await d1.prepare('SELECT title, status FROM meals').first()).toEqual({
				title: 'Sunday soup',
				status: 'cooked'
			});
			expect(await d1.prepare('SELECT meal_id, reason FROM meal_check_ins').first()).toEqual({
				meal_id: meal.id,
				reason: 'Lovely'
			});
			expect(await readUnseenRejections(phone.database)).toEqual([]);
			const other = await openDevice(bob);
			await other.sync();
			for (const device of [phone, other]) {
				expect(await titles(device.database)).toEqual(new Map([[meal.id, 'Sunday soup']]));
			}
		}
	);

	/** A phone that plans a meal and checks in on it offline, while a laptop deletes the recipe. */
	const planWhileDeleted = async (edit?: string) => {
		const laptop = await openDevice(alice);
		const { id } = await saveRecipe(laptop, daysAgo(120));
		await laptop.sync();
		const phone = await openDevice(alice);
		await phone.sync();
		if (edit) await editRecipe(phone, id, edit, daysAgo(20));
		const meal = await planRecipeAsMeal(phone.database, phone.context, id, { date: '2099-01-01' });
		await saveMealCheckIn(phone.database, phone.context, meal.id, {
			status: 'cooked',
			verdict: 'repeat',
			reason: 'Lovely'
		});
		await permanentlyDeleteRecipe(laptop.database, laptop.recipeContext(), id);
		await laptop.sync();
		return { laptop, phone, id, meal };
	};
	const retryNow = (device: Device) =>
		device.database.outbox
			.filter(({ status }) => status === 'pending')
			.modify({ nextAttemptAt: daysAgo(1) });
	const storedMeal = () =>
		d1
			.prepare('SELECT title, reason FROM meals m JOIN meal_check_ins c ON c.meal_id = m.id')
			.first();

	test.each(['user', 'household'])(
		'keeps showing the edit it was planned from, which D1 refused, when the %s syncs first',
		async (first) => {
			const { phone, id, meal } = await planWhileDeleted('Bean stew');
			const order = [phone.syncUser, phone.syncHousehold];
			if (first === 'household') order.reverse();
			for (const sync of order) await sync();
			expect(await titles(phone.database)).toEqual(new Map([[meal.id, 'Bean stew']]));
			await retryNow(phone);
			for (const sync of order) await sync();

			expect(await storedMeal()).toEqual({ title: 'Bean stew', reason: 'Lovely' });
			expect(await titles(phone.database)).toEqual(new Map([[meal.id, 'Bean stew']]));
			// Nothing needs the refused version any more, so it is gone here too.
			const versions = await phone.database.recipeVersions.where('recipeId').equals(id).toArray();
			expect(JSON.stringify(versions)).not.toContain('Bean stew');
		}
	);

	test('goes with its refused version when it is deleted before it was ever sent', async () => {
		const { phone, id, meal } = await planWhileDeleted('Bean stew');
		await phone.syncUser();
		await deleteMeal(phone.database, phone.context, meal.id);
		await phone.syncHousehold();
		await retryNow(phone);
		await phone.sync();

		const versions = await phone.database.recipeVersions.where('recipeId').equals(id).toArray();
		expect(JSON.stringify(versions)).not.toContain('Bean stew');
	});

	test('reaches the household after 100 days away, when D1 no longer has the version', async () => {
		const { laptop, phone, meal } = await planWhileDeleted();
		// A change that the phone misses and that expires, so it loads everything again.
		await saveRecipe(laptop);
		await laptop.sync();
		await nextNight(100);

		await phone.sync();
		await retryNow(phone);
		await phone.sync();

		expect(await storedMeal()).toEqual({ title: 'Sunday soup', reason: 'Lovely' });
		expect(await titles(phone.database)).toEqual(new Map([[meal.id, 'Sunday soup']]));
	});
});
