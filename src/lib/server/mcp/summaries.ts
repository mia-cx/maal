/**
 * The short forms that lists return. An assistant remembers every answer it gets, so a list holds
 * only what someone needs to choose from it, and the `get_` tools return the rest.
 */
import type { MealCheckIn } from '$lib/domain/meals/schema.js';
import type { RecipeAggregate } from '$lib/domain/recipes/schema.js';
import type { RemoteMeal } from '$lib/server/domain/remote-port.js';

export const recipeSummary = (recipe: RecipeAggregate) => ({
	id: recipe.id,
	title: recipe.title,
	sourceSiteName: recipe.sourceSiteName,
	prepTimeMinutes: recipe.prepTimeMinutes,
	cookTimeMinutes: recipe.cookTimeMinutes,
	totalTimeMinutes: recipe.totalTimeMinutes,
	yield: recipe.yield,
	hasPicture: recipe.imageUrl !== null,
	archived: recipe.deletedAt !== null
});

export const mealSummary = (meal: RemoteMeal) => ({
	id: meal.id,
	title: meal.title,
	date: meal.date,
	time: meal.time,
	status: meal.status,
	plannedCookUserId: meal.plannedCookUserId,
	plannedYield: meal.plannedYield,
	hasPicture: meal.imageUrl !== null
});

export const checkInSummary = (checkIn: MealCheckIn) => ({
	id: checkIn.id,
	mealId: checkIn.mealId,
	reporterUserId: checkIn.reporterUserId,
	verdict: checkIn.verdict,
	cookTimeMinutes: checkIn.cookTimeMinutes,
	reason: checkIn.reason,
	createdAt: checkIn.createdAt
});
