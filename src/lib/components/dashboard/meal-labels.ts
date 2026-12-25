import * as m from '$lib/paraglide/messages';
import type { MealFamiliarity } from './schedule-types';
import type { CapacityMode, MealFeedbackVerdict, MealRating } from '$lib/domain/meal-feedback';

export type { CapacityMode, MealFeedbackVerdict, MealRating };

export const familiarityLabels: Record<MealFamiliarity, string> = {
	safe: 'Safe',
	exploration: 'Exploration',
	wildcard: 'Wildcard'
};

export const mealFeedbackVerdictLabels: Record<MealFeedbackVerdict, () => string> = {
	repeat: m.plan_verdict_repeat,
	neutral: m.plan_verdict_neutral,
	avoid: m.plan_verdict_avoid
};

export const capacityModeLabels: Record<CapacityMode, string> = {
	adventurous: 'Adventurous',
	normal: 'Normal',
	low: 'Low',
	survival: 'Survival'
};
