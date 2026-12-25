import { liveQuery } from 'dexie';

import type { MaalDatabase } from '$lib/client/local/database.js';
import { decodeRowsInParts, isDeletedRow } from '$lib/client/local/decode-rows.js';
import { ownCookTimes } from '$lib/domain/meals/own-cook-time.js';
import { MealCheckInSchema } from '$lib/domain/meals/schema.js';

/**
 * How long each recipe takes the household, by recipe ID. It reads the check-ins and then the meals
 * they are about, once for all of them and not for each card. A plan shows a few weeks, while these
 * times can come from any date, so they don't belong to the range it reads.
 */
export const readOwnCookTimes = async (
	database: MaalDatabase,
	householdId: string
): Promise<ReadonlyMap<string, number>> => {
	const timed = (await database.mealCheckIns.toArray()).filter(
		(row) => typeof row.cookTimeMinutes === 'number' && !isDeletedRow(row)
	);
	const mealIds = [...new Set(timed.map(({ mealId }) => mealId))];
	const meals = await database.meals.bulkGet(
		mealIds.filter((mealId) => typeof mealId === 'string')
	);
	const recipeIdByMealId = new Map(
		meals.flatMap((meal) =>
			meal?.householdId === householdId &&
			typeof meal.sourceRecipeId === 'string' &&
			!isDeletedRow(meal)
				? [[meal.id, meal.sourceRecipeId] as const]
				: []
		)
	);
	const { decoded } = await decodeRowsInParts(
		MealCheckInSchema,
		timed.filter(({ mealId }) => recipeIdByMealId.has(String(mealId)))
	);
	return ownCookTimes(recipeIdByMealId, decoded);
};

/** Runs again after a check-in, and not when someone scrolls the plan or moves a meal to come. */
export const liveOwnCookTimes = (database: MaalDatabase, householdId: string) =>
	liveQuery(() => readOwnCookTimes(database, householdId));
