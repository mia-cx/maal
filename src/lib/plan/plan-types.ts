import type { MealFeedbackVerdict } from '$lib/domain/meal-feedback';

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

/** PROTOTYPE: ties a meal to one cooking session that makes several portions. */
export type MealBatch = {
	id: string;
	/** The cooking itself, or portions of it on a later day. */
	role: 'cook' | 'leftover';
	/** On the cooking: how many portions it makes. */
	made?: number;
	/** On portions: the day they were cooked. */
	cookedOn?: string;
	/** On portions: the cooking has happened. */
	isCooked?: boolean;
	frozen?: boolean;
	/** All portions of a batch that have no day yet, shown as one ticket. */
	stack?: boolean;
};

export type Meal = {
	batch?: MealBatch;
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
	ingredients?: string[];
	instructions?: string[];
	latestVerdict?: MealFeedbackVerdict;
	latestCheckIn?: MealCheckIn;
	householdTimeZone?: string;
	/** A recent edit brought this meal back after it was deleted on this device. */
	reinstated?: boolean;
};
