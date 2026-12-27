import { liveQuery } from 'dexie';

import type { MaalDatabase } from '$lib/client/local/database.js';
import { listHouseholdsForProfile } from '$lib/client/local/households.js';
import {
	activeHouseholdKey,
	readActiveProfile,
	recipeNumbersKey
} from '$lib/client/local/profiles.js';
import { readHouseholdMeals, type UnreadableMealRecords } from '$lib/client/meals/queries.js';
import { ownCookTimes } from '$lib/domain/meals/own-cook-time.js';
import type { MealAggregate, MealCheckIn, MealVerdict } from '$lib/domain/meals/schema.js';
import { emptyRecipeStats, type RecipeMenuStats } from '$lib/menu/recipe-defaults.js';

const reviewCounter = {
	repeat: 'worthRepeating',
	neutral: 'neutral',
	avoid: 'neverAgain'
} as const satisfies Record<MealVerdict, keyof RecipeMenuStats['reviewSummary']>;

/** Whose recipes and whose meals the statistics are about. */
interface StatisticsScope {
	readonly profileId: string;
	readonly householdId: string;
}

/** The active profile with its active household, or null when that profile cannot see it. */
const readScope = async (database: MaalDatabase): Promise<StatisticsScope | null> => {
	const profile = await readActiveProfile(database);
	if (!profile) return null;
	const householdId = (await database.uiState.get(activeHouseholdKey(profile.profileId)))?.value;
	if (typeof householdId !== 'string') return null;
	const households = await listHouseholdsForProfile(database, profile.profileId);
	return households.some(({ household }) => household.householdId === householdId)
		? { profileId: profile.profileId, householdId }
		: null;
};

/**
 * One pass over linked meals, then one over their check-ins, matching the prototype's
 * `loadMenuRecipes`: every linked meal counts as planned, `cooked` meals count as cooked, and
 * check-ins from every household member feed the review summary, verdict, and actual time.
 */
const deriveRecipeStatistics = (
	meals: readonly MealAggregate[],
	checkIns: readonly MealCheckIn[]
): Map<string, RecipeMenuStats> => {
	const statsByRecipeId = new Map<string, RecipeMenuStats>();
	const recipeIdByMealId = new Map<string, string>();
	for (const meal of meals) {
		if (meal.sourceRecipeId === null) continue;
		recipeIdByMealId.set(meal.id, meal.sourceRecipeId);
		let stats = statsByRecipeId.get(meal.sourceRecipeId);
		if (!stats) {
			stats = emptyRecipeStats();
			statsByRecipeId.set(meal.sourceRecipeId, stats);
		}
		stats.plannedCount += 1;
		if (meal.status !== 'cooked') continue;
		stats.timesCooked += 1;
		// Undated meals use the status clock: `updatedAt` also moves on unrelated edits.
		const cookedOn = meal.date ?? meal.conflictClocks.status?.occurredAt ?? meal.updatedAt;
		if (!stats.lastCookedAt || cookedOn > stats.lastCookedAt) stats.lastCookedAt = cookedOn;
	}

	const chronological = checkIns.toSorted(
		(left, right) =>
			left.createdAt.localeCompare(right.createdAt) || left.id.localeCompare(right.id)
	);
	for (const checkIn of chronological) {
		const recipeId = checkIn.mealId === null ? undefined : recipeIdByMealId.get(checkIn.mealId);
		if (!recipeId) continue;
		const stats = statsByRecipeId.get(recipeId)!;
		stats.reviewSummary[reviewCounter[checkIn.verdict]] += 1;
		if (checkIn.reason) stats.reviewSummary.notes.push(checkIn.reason);
		stats.latestVerdict = checkIn.verdict;
	}
	for (const [recipeId, minutes] of ownCookTimes(recipeIdByMealId, checkIns)) {
		statsByRecipeId.get(recipeId)!.ownCookTimeMinutes = minutes;
	}
	return statsByRecipeId;
};

export interface RecipeStatistics {
	/** Null when there is no household to count in. */
	readonly scope: StatisticsScope | null;
	readonly byRecipeId: ReadonlyMap<string, RecipeMenuStats>;
	/** Damaged records the statistics could not count. */
	readonly unreadable: UnreadableMealRecords;
}

export const noRecipeStatistics: RecipeStatistics = {
	scope: null,
	byRecipeId: new Map(),
	unreadable: { meals: [], checkIns: [], recipes: [] }
};

/**
 * Menu statistics for the active profile's active household. Deleted meals and check-ins never
 * count; an inaccessible or unset household yields no statistics.
 */
export const readRecipeStatistics = async (database: MaalDatabase): Promise<RecipeStatistics> => {
	const scope = await readScope(database);
	if (!scope) return noRecipeStatistics;
	const { meals, checkIns, unreadable } = await readHouseholdMeals(database, scope.householdId);
	return { scope, byRecipeId: deriveRecipeStatistics(meals, checkIns), unreadable };
};

/**
 * `readRecipeStatistics` as a Dexie live query: re-emits on meal, check-in, profile, household,
 * and membership changes.
 */
export const liveRecipeStatistics = (database: MaalDatabase) =>
	// Keep the querier `async`: Dexie only tracks reads after the first `await` for async functions.
	liveQuery(async () => readRecipeStatistics(database));

/** What a card shows and what its place in the menu follows from. No review notes, which are personal. */
type RememberedNumbers = Readonly<Record<string, Omit<RecipeMenuStats, 'reviewSummary'>>>;

/**
 * The numbers of the last visit, for the first draw of the menu: counting years of meals takes a slow
 * computer more than a second. Null when this profile has none for its active household.
 */
export const recallRecipeStatistics = async (
	database: MaalDatabase
): Promise<RecipeStatistics | null> => {
	// These tables are small. Reading them together is one wait, and it has to end before the recipes.
	const [entries, profiles, memberships] = await Promise.all([
		database.uiState.toArray(),
		database.profiles.toArray(),
		database.memberships.toArray()
	]);
	const state = new Map(entries.map(({ key, value }) => [key, value]));
	const profile = profiles.find(({ profileId }) => profileId === state.get('activeProfileId'));
	if (!profile) return null;
	const { profileId, workosUserId } = profile;
	const membership = memberships.find(
		({ householdId, workosUserId: member, status }) =>
			member === workosUserId &&
			status !== 'revoked' &&
			householdId === state.get(activeHouseholdKey(profileId))
	);
	if (!membership) return null;
	const { householdId } = membership;
	const numbers = state.get(recipeNumbersKey(profileId, householdId)) as
		RememberedNumbers | undefined;
	if (!numbers) return null;
	return {
		...noRecipeStatistics,
		scope: { profileId, householdId },
		byRecipeId: new Map(
			Object.entries(numbers).map(([id, remembered]) => [
				id,
				{ ...emptyRecipeStats(), ...remembered }
			])
		)
	};
};

/** Keeps these for `recallRecipeStatistics`, while the profile and household are on this device. */
export const rememberRecipeStatistics = async (
	database: MaalDatabase,
	{ scope, byRecipeId }: RecipeStatistics
): Promise<void> => {
	if (!scope) return;
	const { profileId, householdId } = scope;
	const { profiles, households, uiState } = database;
	const value: RememberedNumbers = Object.fromEntries(
		[...byRecipeId].map(([id, { reviewSummary, ...numbers }]) => {
			void reviewSummary;
			return [id, numbers];
		})
	);
	await database.transaction('rw', profiles, households, uiState, async () => {
		if (!(await profiles.get(profileId)) || !(await households.get(householdId))) return;
		await uiState.put({ key: recipeNumbersKey(profileId, householdId), value });
	});
};
