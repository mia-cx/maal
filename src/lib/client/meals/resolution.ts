import type { MaalDatabase } from '$lib/client/local/database.js';
import { decodeRows, type DecodedRows } from '$lib/client/local/decode-rows.js';
import type { HouseholdRecord, LocalAggregateRecord } from '$lib/client/local/records.js';
import { rowsWithAny } from '$lib/client/local/rows-with-any.js';
import { readStoredRecipeVersions } from '$lib/client/recipes/versions.js';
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
	type MealCheckIn,
	type RecipeFollowingMeal
} from '$lib/domain/meals/schema.js';
import {
	RecipeVersionSchema,
	type ContentVersion,
	type RecipeVersion
} from '$lib/domain/recipes/versions.js';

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

/** What a list of meals is shown from, exactly as stored. */
export interface StoredMealSources {
	readonly versions: readonly LocalAggregateRecord[];
	readonly checkIns: readonly LocalAggregateRecord[];
	readonly households: readonly HouseholdRecord[];
}

const isId = (value: unknown): value is string => typeof value === 'string';

/**
 * Reads what these meals resolve against on this device: the versions of their recipes, their
 * check-ins, and their households' timezones (spec §5.3). A household follows only its current
 * members' recipes (spec §8.7), so every version of a followed recipe here is one it receives.
 * Inside a live query, the reads make the query re-run when a version arrives, a check-in pins
 * one, or a timezone changes. It takes stored meals too, because such a query has to read
 * everything before it decodes a long list (see `mapInParts`).
 */
export const readMealSources = async (
	database: MaalDatabase,
	meals: readonly (LiveMeal | LocalAggregateRecord)[]
): Promise<StoredMealSources> => {
	if (meals.length === 0) return { versions: [], checkIns: [], households: [] };
	const recipeIds = meals.flatMap((meal) =>
		'followsRecipe' in meal && isId(meal.sourceRecipeId) ? meal.sourceRecipeId : []
	);
	const [versions, checkIns, households] = await Promise.all([
		readStoredRecipeVersions(database, recipeIds),
		rowsWithAny(
			database.mealCheckIns,
			'mealId',
			meals.map(({ id }) => String(id))
		),
		database.households.bulkGet([
			...new Set(meals.map(({ householdId }) => householdId).filter(isId))
		])
	]);
	return {
		versions,
		checkIns,
		households: households.filter((household) => household !== undefined)
	};
};

/** What each of `meals` resolves against, once its sources are decoded. */
export const mealResolution = (
	meals: readonly LiveMeal[],
	households: readonly HouseholdRecord[],
	versions: DecodedRows<RecipeVersion, LocalAggregateRecord>,
	checkIns: DecodedRows<MealCheckIn, LocalAggregateRecord>
): LocalMealResolution => {
	const following = meals.filter(isRecipeFollowingMeal);
	const followedRecipes = new Set(following.map(({ sourceRecipeId }) => sourceRecipeId));
	const followingIds = new Set(following.map(({ id }) => id));
	const versionsByRecipe = Map.groupBy(versions.decoded, ({ recipeId }) => recipeId);
	const checkInsByMeal = Map.groupBy(checkIns.decoded, ({ mealId }) => mealId);
	const damagedRecipes = new Set(
		versions.damaged
			.map(({ recipeId }) => String(recipeId))
			.filter((recipeId) => followedRecipes.has(recipeId))
	);
	const damagedCheckIns = checkIns.damaged.filter(({ mealId }) => followingIds.has(String(mealId)));
	const damagedMeals = new Set(damagedCheckIns.map(({ mealId }) => String(mealId)));
	const timeZones = new Map(
		households.map(({ householdId, timezone }) => [householdId, timezone ?? null] as const)
	);
	return {
		contextOf: (meal) => ({
			versions: versionsByRecipe.get(meal.sourceRecipeId) ?? [],
			checkIns: checkInsByMeal.get(meal.id) ?? [],
			timeZone: timeZones.get(meal.householdId) ?? null,
			complete: !damagedRecipes.has(meal.sourceRecipeId) && !damagedMeals.has(meal.id)
		}),
		unreadableRecipeIds: [...damagedRecipes],
		unreadableCheckInIds: damagedCheckIns.map(({ id }) => id)
	};
};

/** Reads and decodes what these meals resolve against. */
export const loadMealResolution = async (
	database: MaalDatabase,
	meals: readonly LiveMeal[]
): Promise<LocalMealResolution> => {
	const { versions, checkIns, households } = await readMealSources(
		database,
		meals.filter(isRecipeFollowingMeal)
	);
	return mealResolution(
		meals,
		households,
		decodeRows(RecipeVersionSchema, versions),
		decodeRows(MealCheckInSchema, checkIns)
	);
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
