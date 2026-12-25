import type { MealFeedbackVerdict } from '$lib/domain/meal-feedback';
import type { Meal } from '$lib/plan/plan-types';

export type ScheduleMode = 'daily' | 'multi-day' | 'monthly';

export type DailyScrollState = {
	date: string;
	offset: number;
};

export type {
	HouseholdMember,
	Meal,
	MealCheckIn,
	MealFamiliarity,
	MealStatus
} from '$lib/plan/plan-types';

export type MealCheckInPayload = {
	meal: Meal;
	cooked: boolean;
	verdict: MealFeedbackVerdict;
	cookTime?: number;
	reason?: string;
};

export type MealCardLayout = 'column' | 'feature' | 'mini' | 'ticket';

export type MealPickHandler = (meal: Meal, event: PointerEvent) => void;
export type MealSelectHandler = (meal: Meal) => void;
export type MealCheckInHandler = (meal: Meal) => void;
export type MealAddHandler = (date?: string) => void;

export type MealDropTarget =
	{ kind: 'pool'; index: number } | { kind: 'date'; date: string; index: number };
