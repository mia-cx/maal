import type { MaalDatabase } from '$lib/client/local/database.js';
import { decodeRowsInParts } from '$lib/client/local/decode-rows.js';
import { readRecipeVersions } from '$lib/client/recipes/versions.js';
import { LocalDecodeError } from '$lib/domain/contracts/errors.js';
import {
	resolveMeal,
	resolveMealVersion,
	type MealResolutionContext
} from '$lib/domain/meals/recipe-following.js';
import {
	MealCheckInSchema,
	isRecipeFollowingMeal,
	type LiveMeal,
	type MealAggregate,
	type RecipeFollowingMeal
} from '$lib/domain/meals/schema.js';
import type { ContentVersion } from '$lib/domain/recipes/versions.js';

export interface LocalMealResolutionContext extends MealResolutionContext {
	/**
	 * False when a damaged recipe version or check-in is left out of this context. The meal can still
	 * be shown, but it may resolve to another version than it should, so nothing may be stored from it.
	 */
	readonly complete: boolean;
}

export interface LocalMealResolution {
	readonly contextOf: (meal: RecipeFollowingMeal) => LocalMealResolutionContext;
	/** Recipes with a version that could not be read. */
	readonly unreadableRecipeIds: string[];
	readonly unreadableCheckInIds: string[];
}

/**
 * Reads what these meals resolve against on this device: the versions of their recipes, their
 * check-ins, and their households' timezones (spec §5.3). A household follows only its current
 * members' recipes (spec §8.7), so every version of a followed recipe here is one it receives.
 * Inside a live query, the reads make the query re-run when a version arrives, a check-in pins
 * one, or a timezone changes.
 */
export const loadMealResolution = async (
	database: MaalDatabase,
	meals: readonly LiveMeal[]
): Promise<LocalMealResolution> => {
	const following = meals.filter(isRecipeFollowingMeal);
	if (following.length === 0) {
		return {
			contextOf: () => ({ versions: [], checkIns: [], timeZone: null, complete: true }),
			unreadableRecipeIds: [],
			unreadableCheckInIds: []
		};
	}
	const householdIds = [...new Set(following.map(({ householdId }) => householdId))];
	const [versions, checkInRows, households] = await Promise.all([
		readRecipeVersions(
			database,
			following.map(({ sourceRecipeId }) => sourceRecipeId)
		),
		database.mealCheckIns
			.where('mealId')
			.anyOf(following.map(({ id }) => id))
			.toArray(),
		database.households.bulkGet(householdIds)
	]);
	const checkIns = await decodeRowsInParts(MealCheckInSchema, checkInRows);
	const versionsByRecipe = Map.groupBy(versions.decoded, ({ recipeId }) => recipeId);
	const checkInsByMeal = Map.groupBy(checkIns.decoded, ({ mealId }) => mealId);
	const damagedRecipes = new Set(versions.damaged.map(({ recipeId }) => String(recipeId)));
	const damagedMeals = new Set(checkIns.damaged.map(({ mealId }) => String(mealId)));
	const timeZones = new Map(
		householdIds.map((id, index) => [id, households[index]?.timezone ?? null] as const)
	);
	return {
		contextOf: (meal) => ({
			versions: versionsByRecipe.get(meal.sourceRecipeId) ?? [],
			checkIns: checkInsByMeal.get(meal.id) ?? [],
			timeZone: timeZones.get(meal.householdId) ?? null,
			complete: !damagedRecipes.has(meal.sourceRecipeId) && !damagedMeals.has(meal.id)
		}),
		unreadableRecipeIds: [...damagedRecipes],
		unreadableCheckInIds: checkIns.damaged.map(({ id }) => id)
	};
};

/** The meal as readers show it, or null while its version is not here or cannot be read. */
export const resolveLocalMeal = (
	meal: LiveMeal,
	{ contextOf }: Pick<LocalMealResolution, 'contextOf'>
): MealAggregate | null =>
	isRecipeFollowingMeal(meal) ? resolveMeal(meal, contextOf(meal)) : meal;

/**
 * The version a recipe-following meal resolves to on this device, for a write that stores it. Null
 * while it is missing. Refuses when a damaged record could have decided on another version.
 */
export const resolveLocalMealVersion = async (
	database: MaalDatabase,
	meal: RecipeFollowingMeal
): Promise<ContentVersion | null> => {
	const context = (await loadMealResolution(database, [meal])).contextOf(meal);
	if (!context.complete) {
		throw new LocalDecodeError({
			operation: 'resolve meal version',
			message: 'Part of this meal could not be read, so it was not changed.'
		});
	}
	return resolveMealVersion(meal, context);
};
