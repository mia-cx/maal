import type { MealCheckIn } from './schema.js';

/** How many of a recipe's latest reported times count. Older ones say little about how someone cooks now. */
const LATEST_TIMES = 5;

const median = (values: readonly number[]): number => {
	const sorted = values.toSorted((left, right) => left - right);
	const middle = sorted.length / 2;
	return (sorted[Math.ceil(middle) - 1]! + sorted[Math.floor(middle)]!) / 2;
};

/**
 * How long each recipe takes a household, in whole minutes: the median of the last five cooking times
 * its members reported at check-ins (spec §5.4). One typo or one lucky evening doesn't move it. A
 * recipe without a reported time has none. My Menu and the plan both use this.
 */
export const ownCookTimes = (
	recipeIdByMealId: ReadonlyMap<string, string>,
	checkIns: readonly Pick<MealCheckIn, 'id' | 'mealId' | 'createdAt' | 'cookTimeMinutes'>[]
): Map<string, number> => {
	const timesByRecipe = new Map<string, number[]>();
	const latestFirst = checkIns.toSorted(
		(left, right) =>
			right.createdAt.localeCompare(left.createdAt) || right.id.localeCompare(left.id)
	);
	for (const { mealId, cookTimeMinutes } of latestFirst) {
		const recipeId = recipeIdByMealId.get(mealId ?? '');
		if (recipeId === undefined || cookTimeMinutes === null) continue;
		const times = timesByRecipe.get(recipeId) ?? [];
		if (times.length < LATEST_TIMES) times.push(cookTimeMinutes);
		timesByRecipe.set(recipeId, times);
	}
	return new Map(
		[...timesByRecipe].map(([recipeId, times]) => [recipeId, Math.round(median(times))])
	);
};
