import type { MealFeedbackVerdict } from '$lib/domain/meal-feedback';
import type { IngredientLine } from '$lib/recipes/ingredient-display';

export type MealFamiliarity = 'safe' | 'exploration' | 'wildcard';
export type MealStatus = 'planned' | 'cooked' | 'skipped';

export type MealCheckIn = {
	verdict: MealFeedbackVerdict;
	cookTime?: number;
	reason?: string;
};

export type HouseholdMember = {
	id: string;
	userId: string;
	name: string;
	email: string;
	role: string;
};

export type Meal = {
	id: string;
	userRecipeId?: string;
	title: string;
	day?: string;
	date?: string;
	time?: string;
	sortOrder?: number;
	status?: MealStatus;
	plannedCookWorkosUserId?: string;
	prepTimeMinutes?: number;
	cookTimeMinutes?: number;
	adjustedCookTimeMinutes?: number;
	servingsPlanned?: number;
	baseServings?: number;
	familiarity?: MealFamiliarity;
	image?: string;
	description?: string;
	ingredients?: readonly IngredientLine[];
	/** The language the recipe says it is written in. */
	recipeLanguage?: string | null;
	instructions?: string[];
	latestVerdict?: MealFeedbackVerdict;
	latestCheckIn?: MealCheckIn;
	householdTimeZone?: string;
	/** A recent edit brought this meal back after it was deleted on this device. */
	reinstated?: boolean;
};
