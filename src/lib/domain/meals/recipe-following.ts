import { Schema } from 'effect';

import { derivedId } from '$lib/domain/contracts/derived-id.js';
import type { LocalDate } from '$lib/domain/contracts/primitives.js';
import { CURRENT_SCHEMA_VERSION } from '$lib/domain/contracts/versions.js';
import {
	isRecipeAggregate,
	type RecipeAggregate,
	type StoredRecipe
} from '$lib/domain/recipes/schema.js';
import {
	byEffect,
	isContentVersion,
	type ContentVersion,
	type RecipeVersion
} from '$lib/domain/recipes/versions.js';

import {
	MealAggregateSchema,
	RecipeFollowingMealSchema,
	isRecipeFollowingMeal,
	type LiveMeal,
	type MealAggregate,
	type MealCheckIn,
	type RecipeFollowingMeal
} from './schema.js';

/** The fields a meal copy takes from `recipe`, with each row ID passed through `rowId`. */
const recipeContent = (recipe: RecipeAggregate, rowId: (recipeRowId: string) => string) => ({
	title: recipe.title,
	description: recipe.description,
	imageUrl: recipe.imageUrl,
	yield: recipe.yield,
	prepTimeMinutes: recipe.prepTimeMinutes,
	cookTimeMinutes: recipe.cookTimeMinutes,
	totalTimeMinutes: recipe.totalTimeMinutes,
	sourceYieldText: recipe.sourceYieldText,
	sourceDatePublished: recipe.sourceDatePublished,
	sourceDateModified: recipe.sourceDateModified,
	sourceLanguage: recipe.sourceLanguage,
	sourceUrl: recipe.sourceUrl,
	sourceSiteName: recipe.sourceSiteName,
	sourceAuthorName: recipe.sourceAuthorName,
	sourcePublisherName: recipe.sourcePublisherName,
	sourceIsBasedOnUrl: recipe.sourceIsBasedOnUrl,
	sourceImportedAt: recipe.sourceImportedAt,
	sourceHtmlHash: recipe.sourceHtmlHash,
	sourceRatingValue: recipe.sourceRatingValue,
	sourceRatingCount: recipe.sourceRatingCount,
	sourceReviewCount: recipe.sourceReviewCount,
	sourceClaimedMinutes: recipe.sourceClaimedMinutes,
	parseConfidence: recipe.parseConfidence,
	ingredientConfidence: recipe.ingredientConfidence,
	instructionConfidence: recipe.instructionConfidence,
	nutritionConfidence: recipe.nutritionConfidence,
	notes: recipe.userNotes,
	ingredients: recipe.ingredients.map((row) => ({ ...row, id: rowId(row.id) })),
	instructions: recipe.instructions.map((row) => ({ ...row, id: rowId(row.id) })),
	instructionEvents: recipe.instructionEvents.map(({ recipeInstructionId, ...row }) => ({
		...row,
		id: rowId(row.id),
		mealInstructionId: rowId(recipeInstructionId)
	})),
	applianceRequirements: recipe.applianceRequirements.map((row) => ({
		...row,
		id: rowId(row.id)
	})),
	classifications: recipe.classifications.map((row) => ({ ...row, id: rowId(row.id) })),
	media: recipe.media.map((row) => ({ ...row, id: rowId(row.id) })),
	nutritionFacts: recipe.nutritionFacts.map((row) => ({ ...row, id: rowId(row.id) }))
});

/**
 * The meal copy of `recipe` for `meal`. It keeps the meal's own fields and metadata and takes every
 * content field from the recipe, with row IDs from {@link derivedId}. Reading a
 * recipe-following meal and copying it give the same result.
 */
export const copyRecipeIntoMeal = (meal: LiveMeal, recipe: RecipeAggregate): MealAggregate =>
	Schema.decodeUnknownSync(MealAggregateSchema)({
		schemaVersion: meal.schemaVersion,
		revision: meal.revision,
		createdAt: meal.createdAt,
		updatedAt: meal.updatedAt,
		deletedAt: meal.deletedAt,
		conflictClocks: meal.conflictClocks,
		id: meal.id,
		householdId: meal.householdId,
		sourceRecipeId: recipe.id,
		date: meal.date,
		time: meal.time,
		sortOrder: meal.sortOrder,
		plannedCookUserId: meal.plannedCookUserId,
		plannedYield: meal.plannedYield,
		status: meal.status,
		...recipeContent(recipe, (recipeRowId) => derivedId(meal.id, recipeRowId))
	});

/** What `meal` becomes when nothing of its recipe is left: its place in the plan, and a title. */
export const mealWithoutRecipe = (meal: RecipeFollowingMeal, title: string): MealAggregate =>
	Schema.decodeUnknownSync(MealAggregateSchema)({
		...meal,
		sourceRecipeId: null,
		title,
		description: null,
		imageUrl: null,
		yield: null,
		prepTimeMinutes: null,
		cookTimeMinutes: null,
		totalTimeMinutes: null,
		sourceYieldText: null,
		sourceDatePublished: null,
		sourceDateModified: null,
		sourceLanguage: null,
		sourceUrl: null,
		sourceSiteName: null,
		sourceAuthorName: null,
		sourcePublisherName: null,
		sourceIsBasedOnUrl: null,
		sourceImportedAt: meal.createdAt,
		sourceHtmlHash: null,
		sourceRatingValue: null,
		sourceRatingCount: null,
		sourceReviewCount: null,
		sourceClaimedMinutes: null,
		parseConfidence: null,
		ingredientConfidence: null,
		instructionConfidence: null,
		nutritionConfidence: null,
		notes: null,
		ingredients: [],
		instructions: [],
		instructionEvents: [],
		applianceRequirements: [],
		classifications: [],
		media: [],
		nutritionFacts: []
	});

/** True when two recipes give a meal the same content. Both must be decoded, so fields compare in order. */
export const sameRecipeContent = (left: RecipeAggregate, right: RecipeAggregate): boolean =>
	JSON.stringify(recipeContent(left, String)) === JSON.stringify(recipeContent(right, String));

/**
 * The version a recipe write adds (spec §5.2): `content` when it creates the recipe or changes what a
 * meal shows, `deletion` when it takes a live recipe to the bin or purges it, and null otherwise,
 * such as a restore or a purge from the bin. Both sides must be decoded.
 */
export const versionChange = (
	before: StoredRecipe | undefined,
	after: StoredRecipe | undefined
): 'content' | 'deletion' | null => {
	const wasLive = before !== undefined && isRecipeAggregate(before) && before.deletedAt === null;
	if (after === undefined || !isRecipeAggregate(after) || after.deletedAt !== null) {
		return wasLive ? 'deletion' : null;
	}
	if (before === undefined || !isRecipeAggregate(before)) return 'content';
	return sameRecipeContent(before, after) ? null : 'content';
};

const dateFormatters = new Map<string, Intl.DateTimeFormat>();

/** The calendar date of `instant` in `timeZone`, or in UTC when it is null. */
export const localDateOf = (instant: string, timeZone: string | null): LocalDate => {
	const zone = timeZone ?? 'UTC';
	let formatter = dateFormatters.get(zone);
	if (formatter === undefined) {
		formatter = new Intl.DateTimeFormat('en-CA', {
			timeZone: zone,
			year: 'numeric',
			month: '2-digit',
			day: '2-digit'
		});
		dateFormatters.set(zone, formatter);
	}
	return formatter.format(new Date(instant)) as LocalDate;
};

/** What a recipe-following meal resolves against: its recipe's versions and its check-ins. */
export interface MealResolutionContext {
	readonly versions: readonly RecipeVersion[];
	readonly checkIns: readonly MealCheckIn[];
	/** The household's timezone; null resolves dates in UTC. */
	readonly timeZone: string | null;
}

const byCreation = (left: MealCheckIn, right: MealCheckIn): number =>
	left.createdAt === right.createdAt
		? left.id.localeCompare(right.id)
		: left.createdAt.localeCompare(right.createdAt);

/** The first deletion marker that took effect after the meal was planned, if any. */
const deletionCap = (meal: RecipeFollowingMeal, sorted: readonly RecipeVersion[]) =>
	sorted.find((version) => !isContentVersion(version) && version.effectiveAt > meal.createdAt);

/**
 * The version a recipe-following meal shows (spec §5.3), or null while it is not on this device.
 * The earliest live check-in pin decides; otherwise the newest content version in effect when the
 * meal's date ends, among those before the first deletion after the meal was planned, falling back
 * to the earliest of them. The result depends on synced data only, never on a device clock.
 */
export const resolveMealVersion = (
	meal: RecipeFollowingMeal,
	context: MealResolutionContext
): ContentVersion | null => {
	const sorted = context.versions
		.filter(({ recipeId }) => recipeId === meal.sourceRecipeId)
		.toSorted(byEffect);
	const pin = context.checkIns
		.filter(
			({ mealId, deletedAt, recipeVersionId }) =>
				mealId === meal.id && deletedAt === null && recipeVersionId !== null
		)
		.toSorted(byCreation)[0];
	if (pin !== undefined) {
		const pinned = sorted.find(({ id }) => id === pin.recipeVersionId);
		return pinned !== undefined && isContentVersion(pinned) ? pinned : null;
	}
	const cap = deletionCap(meal, sorted);
	const candidates = sorted
		.filter(isContentVersion)
		.filter((version) => cap === undefined || byEffect(version, cap) < 0);
	const date = meal.date;
	const inEffect =
		date === null
			? candidates
			: candidates.filter(({ effectiveAt }) => localDateOf(effectiveAt, context.timeZone) <= date);
	return inEffect.at(-1) ?? candidates[0] ?? null;
};

/**
 * What a reader shows for a live meal: a meal copy as stored, and a recipe-following meal as the
 * version it resolves to. Null while that version is not on this device, so the meal stays out of
 * views until it arrives.
 */
export const resolveMeal = (
	meal: LiveMeal,
	context: MealResolutionContext
): MealAggregate | null => {
	if (!isRecipeFollowingMeal(meal)) return meal;
	const version = resolveMealVersion(meal, context);
	return version === null ? null : copyRecipeIntoMeal(meal, version.recipe);
};

/** Where and for how many a recipe is planned. Omitted fields are null; servings follow the recipe. */
export interface PlanMealOptions {
	date?: string | null;
	time?: string | null;
	sortOrder?: number | null;
	plannedCookUserId?: string | null;
	plannedYield?: number | null;
}

/** A new recipe-following meal of `recipe`: planning stores only the meal's own fields (spec §5.3). */
export const planRecipeFollowingMeal = (input: {
	readonly recipe: RecipeAggregate;
	readonly householdId: string;
	readonly mealId: string;
	readonly occurredAt: string;
	readonly options?: PlanMealOptions;
}): RecipeFollowingMeal => {
	const options = input.options ?? {};
	return Schema.decodeUnknownSync(RecipeFollowingMealSchema)({
		schemaVersion: CURRENT_SCHEMA_VERSION,
		revision: 0,
		createdAt: input.occurredAt,
		updatedAt: input.occurredAt,
		deletedAt: null,
		conflictClocks: {},
		id: input.mealId,
		householdId: input.householdId,
		sourceRecipeId: input.recipe.id,
		followsRecipe: true,
		date: options.date ?? null,
		time: options.time ?? null,
		sortOrder: options.sortOrder ?? null,
		plannedCookUserId: options.plannedCookUserId ?? null,
		plannedYield:
			options.plannedYield ??
			(input.recipe.yield === null ? null : Math.max(1, Math.round(input.recipe.yield))),
		status: 'planned'
	});
};
