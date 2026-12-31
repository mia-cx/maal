import { check, index, real, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';

import { enumCheck, mutableColumns, nullablePair, nullablePositive } from './common.js';
import {
	groceryMarkActionValues,
	groceryMarkKindValues,
	pantryPlaceValues,
	pantryStatusValues
} from './enums.js';
import { households } from './identity.js';

/**
 * The grocery list and what is at home (spec §5.6). Foods, units and meals have no foreign key, like
 * in recipes: a mark outlives its meal, and D1 stores the ID of a food it doesn't know yet.
 */
const householdId = () =>
	text('household_id')
		.notNull()
		.references(() => households.householdId, { onDelete: 'cascade' });

export const groceryMarks = sqliteTable(
	'grocery_marks',
	{
		id: text('id').primaryKey(),
		householdId: householdId(),
		mealId: text('meal_id').notNull(),
		foodId: text('food_id'),
		label: text('label').notNull(),
		kind: text('kind', { enum: groceryMarkKindValues }).notNull(),
		action: text('action', { enum: groceryMarkActionValues }).notNull(),
		quantity: real('quantity'),
		unitId: text('unit_id'),
		unitLabel: text('unit_label'),
		...mutableColumns()
	},
	(table) => [
		index('grocery_marks_household_idx').on(table.householdId),
		index('grocery_marks_food_idx').on(table.foodId),
		enumCheck('grocery_marks_kind_check', table.kind, groceryMarkKindValues),
		enumCheck('grocery_marks_action_check', table.action, groceryMarkActionValues),
		check('grocery_marks_quantity_check', nullablePositive(table.quantity))
	]
);

export const groceryItems = sqliteTable(
	'grocery_items',
	{
		id: text('id').primaryKey(),
		householdId: householdId(),
		foodId: text('food_id'),
		label: text('label').notNull(),
		quantity: real('quantity'),
		unitId: text('unit_id'),
		boughtAt: text('bought_at'),
		...mutableColumns()
	},
	(table) => [
		index('grocery_items_household_idx').on(table.householdId),
		index('grocery_items_food_idx').on(table.foodId),
		check('grocery_items_quantity_check', nullablePositive(table.quantity))
	]
);

export const pantryItems = sqliteTable(
	'pantry_items',
	{
		id: text('id').primaryKey(),
		householdId: householdId(),
		foodId: text('food_id').notNull(),
		status: text('status', { enum: pantryStatusValues }).notNull(),
		place: text('place', { enum: pantryPlaceValues }).notNull(),
		quantity: real('quantity'),
		unitId: text('unit_id'),
		countedAt: text('counted_at'),
		boughtAt: text('bought_at'),
		...mutableColumns()
	},
	(table) => [
		uniqueIndex('pantry_items_household_food_unique').on(table.householdId, table.foodId),
		index('pantry_items_food_idx').on(table.foodId),
		enumCheck('pantry_items_status_check', table.status, pantryStatusValues),
		enumCheck('pantry_items_place_check', table.place, pantryPlaceValues),
		check('pantry_items_quantity_check', nullablePositive(table.quantity)),
		check('pantry_items_counted_check', nullablePair(table.quantity, table.countedAt))
	]
);
