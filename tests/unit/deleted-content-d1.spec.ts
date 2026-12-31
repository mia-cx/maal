import 'fake-indexeddb/auto';

import { uuidv7 } from 'uuidv7';
import { describe, expect, test } from 'vitest';

import { deleteMeal, planRecipeAsMeal, saveMealCheckIn } from '$lib/client/meals/index.js';
import { deleteRecipe, permanentlyDeleteRecipe, restoreRecipe } from '$lib/client/recipes/index.js';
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
	saveRecipe,
	titles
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

/** The nightly cleanup, a day after everything so far arrived. */
const nextNight = async () => {
	await d1
		.prepare(
			`UPDATE sync_changes SET received_at = strftime('%Y-%m-%dT%H:%M:%fZ', received_at, '-1 day')`
		)
		.run();
	await runScheduledSyncRetention(d1);
};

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

	test('includes what a deleted check-in said', async () => {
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
		const deletedAt = new Date().toISOString() as `${string}Z`;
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
					entityId: checkIn!.id,
					conflictGroups: ['response'],
					operation: 'delete',
					occurredAt: deletedAt,
					aggregate: { ...checkIn, deletedAt }
				}
			]
		});
		await nextNight();

		expect(await tablesWith('Too much garlic')).toEqual([]);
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
