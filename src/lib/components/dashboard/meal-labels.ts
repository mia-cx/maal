import * as m from '$lib/paraglide/messages';
import type { MealFamiliarity } from './schedule-types';
import type { CapacityMode, MealFeedbackVerdict, MealRating } from '$lib/domain/meal-feedback';

export type { CapacityMode, MealFeedbackVerdict, MealRating };

export const familiarityLabels: Record<MealFamiliarity, () => string> = {
	safe: m.plan_familiarity_safe,
	exploration: m.plan_familiarity_exploration,
	wildcard: m.plan_familiarity_wildcard
};

export const mealFeedbackVerdictLabels: Record<MealFeedbackVerdict, () => string> = {
	repeat: m.plan_verdict_repeat,
	neutral: m.plan_verdict_neutral,
	avoid: m.plan_verdict_avoid
};
