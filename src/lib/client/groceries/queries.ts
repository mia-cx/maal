import type { Schema } from 'effect';

import type { MaalDatabase } from '$lib/client/local/database.js';
import { decodeRowsInParts, isDeletedRow, isInstant } from '$lib/client/local/decode-rows.js';
import type { LocalAggregateRecord } from '$lib/client/local/records.js';
import { rowsWithAny } from '$lib/client/local/rows-with-any.js';
import { listHouseholdMealsInRange } from '$lib/client/meals/queries.js';
import { readFoodNames, type FoodName } from '$lib/client/taxonomy/queries.js';
import {
	SPARE_FOOD_DAYS,
	addDays,
	mealsNeededSince,
	type GroceryListInput,
	type PlannedMeal
} from '$lib/domain/groceries/list.js';
import {
	GroceryItemSchema,
	GroceryMarkSchema,
	PantryItemSchema,
	type GroceryItem,
	type GroceryMark,
	type PantryItem
} from '$lib/domain/groceries/schema.js';
import type { MealAggregate } from '$lib/domain/meals/schema.js';

export interface GroceryRange {
	readonly start: string;
	readonly end: string;
}

/** The part of a meal that the list is worked out from. */
export const toPlannedMeal = (meal: MealAggregate & { readonly date: string }): PlannedMeal => ({
	id: meal.id,
	title: meal.title,
	date: meal.date,
	cookedAt:
		meal.status === 'cooked' ? (meal.conflictClocks.status?.occurredAt ?? meal.updatedAt) : null,
	// Without a yield nobody knows how much the recipe makes, so it counts as it is.
	scale: meal.plannedYield && meal.yield ? meal.plannedYield / meal.yield : 1,
	ingredients: meal.ingredients.flatMap((ingredient) => {
		const label = ingredient.sourceFoodLabel.trim() || ingredient.originalText.trim();
		return label === ''
			? []
			: {
					foodId: ingredient.foodId,
					label,
					// The top of a range, so nobody comes home with too little.
					quantity: ingredient.quantityMax ?? ingredient.quantity,
					unitId: ingredient.unitId,
					unitLabel: ingredient.sourceUnitLabel
				};
	})
});

/**
 * The dated meals that the list needs. Apart from what people tick, so that a tick doesn't read and
 * decode weeks of meals again.
 */
export const readPlannedMeals = async (
	database: MaalDatabase,
	householdId: string,
	range: GroceryRange
): Promise<PlannedMeal[]> =>
	(await listHouseholdMealsInRange(database, householdId, range)).flatMap((meal) => {
		const { date, status } = meal;
		return date === null || status === 'skipped' ? [] : toPlannedMeal({ ...meal, date });
	});

const liveRows = async <A, I, Row extends { readonly deletedAt?: unknown }>(
	schema: Schema.Schema<A, I>,
	rows: readonly Row[]
): Promise<A[]> =>
	(
		await decodeRowsInParts(
			schema,
			rows.filter((row) => !isDeletedRow(row))
		)
	).decoded;

const pantryRows = (database: MaalDatabase, householdId: string) =>
	database.pantryItems.where('householdId').equals(householdId).toArray();

/** What is at home. A damaged record is left out, as everywhere. */
export const readPantry = async (
	database: MaalDatabase,
	householdId: string
): Promise<PantryItem[]> => liveRows(PantryItemSchema, await pantryRows(database, householdId));

export type GroceryRecords = Pick<GroceryListInput, 'marks' | 'items' | 'pantry' | 'droppedMeals'>;

const isDropped = (meal: LocalAggregateRecord): boolean =>
	isDeletedRow(meal) || meal.status === 'skipped';

/** When a dropped meal was deleted or skipped. It is a stored row, so any part can be damaged. */
const droppedAt = (meal: LocalAggregateRecord): string | null =>
	[meal.deletedAt, meal.conflictClocks?.status?.occurredAt, meal.updatedAt].find(isInstant) ?? null;

/** What people did: the ticks and answers about `meals`, what they added, and what is at home. */
export const readGroceryRecords = async (
	database: MaalDatabase,
	householdId: string,
	{ meals, today }: { readonly meals: readonly PlannedMeal[]; readonly today: string }
): Promise<GroceryRecords> => {
	// A day more than the list needs, because a date here can be another one in UTC.
	const firstDay = addDays(today, -SPARE_FOOD_DAYS - 1);
	const recently = `${firstDay}T00:00:00.000Z`;
	const [deleted, dated] = await Promise.all([
		database.meals.where('deletedAt').aboveOrEqual(recently).toArray(),
		database.meals
			.where('[householdId+date]')
			.between([householdId, firstDay], [householdId, '\uffff'])
			.toArray()
	]);
	const dropped = [...deleted, ...dated].filter(
		(meal) => meal.householdId === householdId && isDropped(meal)
	);
	const [ofMeals, recent, items, pantry] = await Promise.all([
		rowsWithAny<GroceryMark>(
			database.groceryMarks,
			'mealId',
			[...meals, ...dropped].map(({ id }) => id)
		),
		database.groceryMarks
			.where('[householdId+updatedAt]')
			.between([householdId, recently], [householdId, '\uffff'])
			.toArray(),
		database.groceryItems.where('householdId').equals(householdId).toArray(),
		pantryRows(database, householdId)
	]);
	const planned = new Set(meals.map(({ id }) => id));
	const elsewhere = [...new Set(recent.map(({ mealId }) => mealId))].filter(
		(id) => !planned.has(id)
	);
	const found = await database.meals.bulkGet(elsewhere);
	const droppedMeals = new Map([
		...elsewhere.flatMap((id, index) => {
			const meal = found[index];
			const isGone = meal === undefined || meal.householdId !== householdId || isDropped(meal);
			return isGone ? [[id, null] as const] : [];
		}),
		...dropped.map((meal) => [meal.id, droppedAt(meal)] as const)
	]);
	const marks = new Map<string, GroceryMark>(
		[...ofMeals, ...recent]
			.filter((mark) => mark.householdId === householdId)
			.map((mark) => [mark.id, mark])
	);
	// Everything is read, so the long decode can pause without losing the live query.
	const decodedMarks = await liveRows(GroceryMarkSchema, [...marks.values()]);
	const decodedItems: GroceryItem[] = await liveRows(GroceryItemSchema, items);
	return {
		marks: decodedMarks,
		items: decodedItems,
		pantry: await liveRows(PantryItemSchema, pantry),
		droppedMeals
	};
};

/** The first day whose meals matter for `range`: earlier ones used some of what is at home. */
export const firstMealDay = (
	input: Parameters<typeof mealsNeededSince>[0],
	range: GroceryRange
): string => {
	const since = mealsNeededSince(input);
	return since < range.start ? since : range.start;
};

export interface GroceryFoods {
	/** The food that replaced a merged one. */
	readonly merged: Readonly<Record<string, string>>;
	readonly names: Readonly<Record<string, FoodName>>;
}

/** What the household calls every food, and which foods became one. */
export const readGroceryFoods = async (
	database: MaalDatabase,
	reader: { readonly householdId: string; readonly locale: string }
): Promise<GroceryFoods> => {
	const [names, foods] = await Promise.all([
		readFoodNames(database, reader),
		database.foods.toArray()
	]);
	const next = new Map(
		foods.flatMap(({ id, mergedIntoId }) => (mergedIntoId ? [[id, mergedIntoId]] : []))
	);
	const last = (foodId: string): string => {
		const seen = new Set<string>();
		let id = foodId;
		while (next.has(id) && !seen.has(id)) {
			seen.add(id);
			id = next.get(id)!;
		}
		return id;
	};
	return { names, merged: Object.fromEntries([...next.keys()].map((id) => [id, last(id)])) };
};
