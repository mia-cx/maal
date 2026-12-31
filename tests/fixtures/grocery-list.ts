import type { MaalDatabase } from '$lib/client/local/database.js';
import { readGroceryRecords, readPlannedMeals } from '$lib/client/groceries/index.js';
import { loadEffectiveTaxonomyPreferences } from '$lib/client/taxonomy/effective-preferences.js';
import { groceryRows, pantryView, type GroceryRow } from '$lib/domain/groceries/list.js';

/** The day every grocery test shops on. */
export const today = '2026-12-29';
export const range = { start: today, end: '2027-01-03' };

/** The rows of a household's grocery list, worked out from its records as the page does. */
export const listOf = async (
	database: MaalDatabase,
	householdId: string
): Promise<GroceryRow[]> => {
	const meals = await readPlannedMeals(database, householdId, range);
	return groceryRows({
		...(await readGroceryRecords(database, householdId, { meals, today })),
		meals,
		today,
		range,
		measures: await loadEffectiveTaxonomyPreferences(database, {
			workosUserId: 'nobody',
			householdId,
			locale: 'en-GB'
		}),
		mergedFoods: {},
		dateOf: (instant) => instant.slice(0, 10)
	});
};

/** Each row in words, such as "bought tomatoes 800 grams", for comparing whole lists. */
export const describeList = async (
	database: MaalDatabase,
	householdId: string
): Promise<string[]> =>
	(await listOf(database, householdId))
		.map(({ status, label, amounts, isSpare }) =>
			[
				status,
				label,
				...amounts.map(({ quantity, unitId }) => `${Number(quantity.toFixed(3))} ${unitId}`),
				isSpare ? 'without a meal' : ''
			]
				.join(' ')
				.trim()
		)
		.toSorted();

/** What the household has at home, in words. */
export const describePantry = async (
	database: MaalDatabase,
	householdId: string
): Promise<string[]> => {
	const meals = await readPlannedMeals(database, householdId, range);
	const records = await readGroceryRecords(database, householdId, { meals, today });
	return pantryView({
		...records,
		meals,
		today,
		measures: { units: {}, foods: {} },
		mergedFoods: {},
		dateOf: (instant) => instant.slice(0, 10)
	})
		.map(({ item, quantity }) => [item.status, item.place, quantity ?? ''].join(' ').trim())
		.toSorted();
};
