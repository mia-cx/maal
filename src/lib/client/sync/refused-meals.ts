import { uuidv7 } from 'uuidv7';

import type { MaalDatabase } from '$lib/client/local/database.js';
import { decodeRows } from '$lib/client/local/decode-rows.js';
import type { OutboxRecord } from '$lib/client/local/records.js';
import { loadMealResolution } from '$lib/client/meals/resolution.js';
import { removePurgedRecipeVersions } from '$lib/client/recipes/versions.js';
import type { UtcInstant } from '$lib/domain/contracts/primitives.js';
import { resolveMeal } from '$lib/domain/meals/recipe-following.js';
import { StoredMealSchema, isLiveMeal, isRecipeFollowingMeal } from '$lib/domain/meals/schema.js';

/** What {@link copyRefusedMeals} reads and writes. */
export const refusedMealTables = (database: MaalDatabase) => [
	database.meals,
	database.mealCheckIns,
	database.recipes,
	database.recipeVersions,
	database.households,
	database.outbox
];

/**
 * Saves meals that the server never had and refused as `tombstoned_entity`: the recipe they follow was
 * deleted for good before they arrived. This device still has what they show, so each becomes a meal
 * copy, as the server makes of the meals it knows, and goes up again. Their check-ins wait for them.
 * A copy follows nothing, so it can't be refused for this again.
 *
 * The server remembers what it refused, so the changes get new IDs. Returns the IDs they had. Run it in
 * a transaction over {@link refusedMealTables}.
 */
export const copyRefusedMeals = async (
	database: MaalDatabase,
	mealIds: ReadonlySet<string>,
	now: Date
): Promise<ReadonlySet<string>> => {
	const replaced = new Set<string>();
	for (const mealId of mealIds) {
		const changes = await database.outbox
			.where('aggregateId')
			.equals(mealId)
			.filter(({ entityKind, status }) => entityKind === 'meal' && status !== 'rejected')
			.toArray();
		// The server has had this meal, so it was the meal that was deleted.
		if (changes.some(({ status }) => status === 'acknowledged')) continue;
		const stored = await database.meals.get(mealId);
		const [meal] = decodeRows(StoredMealSchema, stored ? [stored] : []).decoded;
		if (!meal || !isLiveMeal(meal) || !isRecipeFollowingMeal(meal) || meal.deletedAt !== null) {
			continue;
		}
		const context = (await loadMealResolution(database, [meal])).contextOf(meal);
		const copy = context.complete ? resolveMeal(meal, context) : null;
		if (copy === null) continue;

		const newIds = new Map(changes.map(({ mutationId }) => [mutationId, uuidv7()]));
		const kept = {
			...copy,
			sourceRecipeId: null,
			conflictClocks: Object.fromEntries(
				Object.entries(copy.conflictClocks).map(([group, clock]) => [
					group,
					{ ...clock, mutationId: newIds.get(clock.mutationId) ?? clock.mutationId }
				])
			)
		};
		await database.meals.put(kept);
		await database.outbox.bulkDelete([...newIds.keys()]);
		await database.outbox.bulkAdd(
			changes.map((row): OutboxRecord => ({
				...row,
				mutationId: newIds.get(row.mutationId)!,
				status: 'pending',
				nextAttemptAt: now.toISOString() as UtcInstant,
				...(row.snapshot !== undefined && { snapshot: kept })
			}))
		);
		const recipe = await database.recipes.get(meal.sourceRecipeId);
		if (recipe && 'purgedAt' in recipe) {
			await removePurgedRecipeVersions(database, meal.sourceRecipeId);
		}
		for (const mutationId of newIds.keys()) replaced.add(mutationId);
	}
	return replaced;
};
