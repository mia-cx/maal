import { sql } from 'drizzle-orm';
import {
	check,
	foreignKey,
	index,
	integer,
	real,
	sqliteTable,
	text,
	uniqueIndex,
	type AnySQLiteColumn
} from 'drizzle-orm/sqlite-core';
import { enumCheck, mutableColumns, nullablePair } from './common.js';
import { catalogSourceValues, catalogStatusValues, foodPreferenceValues } from './enums.js';
import { households, users } from './identity.js';

/**
 * Foods, units, their aliases, and food weights form one catalog shared by everyone (spec §5.5).
 * A row starts `in_review`, usable by its submitter and their households, and reaches everyone once
 * it is `in_production`. A correction is an `in_review` row whose `corrects_id` names the row it
 * changes; approving it updates that row in place, so its ID never changes.
 *
 * A row with a `household_id` belongs to that household alone: it has no submitter, is never
 * reviewed, and goes when the household goes. The sync repositories enforce that, because SQLite can
 * only add a CHECK by rebuilding the table.
 */
const catalogColumns = (self: () => AnySQLiteColumn) => ({
	status: text('status', { enum: catalogStatusValues }).notNull().default('in_review'),
	source: text('source', { enum: catalogSourceValues }).notNull(),
	submittedByUserId: text('submitted_by_user_id').references(() => users.workosUserId, {
		onDelete: 'set null'
	}),
	correctsId: text('corrects_id').references(self, { onDelete: 'cascade' }),
	...mutableColumns(),
	householdId: text('household_id').references(() => households.householdId, {
		onDelete: 'cascade'
	})
});

type CatalogTable = Record<
	'status' | 'source' | 'submittedByUserId' | 'householdId' | 'correctsId',
	AnySQLiteColumn
>;

const catalogConstraints = (name: string, table: CatalogTable) => [
	index(`${name}_submitter_idx`).on(table.submittedByUserId),
	index(`${name}_household_idx`).on(table.householdId),
	enumCheck(`${name}_status_check`, table.status, catalogStatusValues),
	enumCheck(`${name}_source_check`, table.source, catalogSourceValues),
	check(
		`${name}_correction_in_review_check`,
		sql`${table.correctsId} IS NULL OR ${table.status} = 'in_review'`
	)
];

export const units = sqliteTable(
	'units',
	{
		id: text('id').primaryKey(),
		baseUnitId: text('base_unit_id').notNull(),
		toBaseFactor: real('to_base_factor').notNull().default(1),
		toBaseOffset: real('to_base_offset').notNull().default(0),
		...catalogColumns((): AnySQLiteColumn => units.id)
	},
	(table) => [
		uniqueIndex('units_id_base_unit_unique').on(table.id, table.baseUnitId),
		foreignKey({
			columns: [table.baseUnitId],
			foreignColumns: [table.id],
			name: 'units_base_unit_fk'
		}),
		check('units_factor_positive', sql`${table.toBaseFactor} > 0`),
		...catalogConstraints('units', table)
	]
);

export const unitAliases = sqliteTable(
	'unit_aliases',
	{
		id: text('id').primaryKey(),
		unitId: text('unit_id').notNull(),
		baseUnitId: text('base_unit_id').notNull(),
		alias: text('alias').notNull(),
		pluralAlias: text('plural_alias'),
		locale: text('locale').notNull(),
		sourceDomain: text('source_domain'),
		defaultForLocale: integer('default_for_locale', { mode: 'boolean' }).notNull().default(false),
		...catalogColumns((): AnySQLiteColumn => unitAliases.id)
	},
	(table) => [
		foreignKey({
			columns: [table.unitId, table.baseUnitId],
			foreignColumns: [units.id, units.baseUnitId],
			name: 'unit_aliases_unit_base_fk'
		}).onDelete('cascade'),
		uniqueIndex('unit_aliases_default_per_base_locale')
			.on(table.baseUnitId, table.locale)
			.where(
				sql`${table.defaultForLocale} = 1 AND ${table.sourceDomain} IS NULL AND ${table.status} = 'in_production'`
			),
		index('unit_aliases_unit_idx').on(table.unitId),
		index('unit_aliases_lookup_idx').on(table.sourceDomain, table.locale, table.alias),
		check(
			'unit_aliases_domain_not_default_check',
			sql`${table.sourceDomain} IS NULL OR ${table.defaultForLocale} = 0`
		),
		...catalogConstraints('unit_aliases', table)
	]
);

const defaultMeasureColumns = () => ({
	defaultMeasureUnitId: text('default_measure_unit_id'),
	defaultMeasureBaseUnitId: text('default_measure_base_unit_id')
});

export const foods = sqliteTable(
	'foods',
	{
		id: text('id').primaryKey(),
		...defaultMeasureColumns(),
		/** Set when this food turned out to be a duplicate: readers show the food it names instead. */
		mergedIntoId: text('merged_into_id').references((): AnySQLiteColumn => foods.id, {
			onDelete: 'set null'
		}),
		...catalogColumns((): AnySQLiteColumn => foods.id)
	},
	(table) => [
		foreignKey({
			columns: [table.defaultMeasureUnitId, table.defaultMeasureBaseUnitId],
			foreignColumns: [units.id, units.baseUnitId],
			name: 'foods_default_measure_unit_base_fk'
		}).onDelete('set null'),
		index('foods_merged_into_idx').on(table.mergedIntoId),
		check(
			'foods_default_measure_pair_check',
			nullablePair(table.defaultMeasureUnitId, table.defaultMeasureBaseUnitId)
		),
		check(
			'foods_not_merged_into_itself',
			sql`${table.mergedIntoId} IS NULL OR ${table.mergedIntoId} <> ${table.id}`
		),
		...catalogConstraints('foods', table)
	]
);

export const foodAliases = sqliteTable(
	'food_aliases',
	{
		id: text('id').primaryKey(),
		foodId: text('food_id')
			.notNull()
			.references(() => foods.id, { onDelete: 'cascade' }),
		alias: text('alias').notNull(),
		pluralAlias: text('plural_alias'),
		locale: text('locale').notNull(),
		sourceDomain: text('source_domain'),
		defaultForLocale: integer('default_for_locale', { mode: 'boolean' }).notNull().default(false),
		...defaultMeasureColumns(),
		...catalogColumns((): AnySQLiteColumn => foodAliases.id)
	},
	(table) => [
		foreignKey({
			columns: [table.defaultMeasureUnitId, table.defaultMeasureBaseUnitId],
			foreignColumns: [units.id, units.baseUnitId],
			name: 'food_aliases_default_measure_unit_base_fk'
		}).onDelete('set null'),
		uniqueIndex('food_aliases_default_per_food_locale')
			.on(table.foodId, table.locale)
			.where(
				sql`${table.defaultForLocale} = 1 AND ${table.sourceDomain} IS NULL AND ${table.status} = 'in_production'`
			),
		index('food_aliases_food_idx').on(table.foodId),
		index('food_aliases_lookup_idx').on(table.sourceDomain, table.locale, table.alias),
		check(
			'food_aliases_domain_not_default_check',
			sql`${table.sourceDomain} IS NULL OR ${table.defaultForLocale} = 0`
		),
		check(
			'food_aliases_default_measure_pair_check',
			nullablePair(table.defaultMeasureUnitId, table.defaultMeasureBaseUnitId)
		),
		...catalogConstraints('food_aliases', table)
	]
);

/**
 * What one of a unit weighs for a food: 1 cup of flour is 120 g, 1 clove of garlic is 5 g. One row
 * for any volume unit converts every volume of that food, because volume units share a base.
 */
export const foodWeights = sqliteTable(
	'food_weights',
	{
		id: text('id').primaryKey(),
		foodId: text('food_id')
			.notNull()
			.references(() => foods.id, { onDelete: 'cascade' }),
		unitId: text('unit_id')
			.notNull()
			.references(() => units.id, { onDelete: 'cascade' }),
		grams: real('grams').notNull(),
		...catalogColumns((): AnySQLiteColumn => foodWeights.id)
	},
	(table) => [
		uniqueIndex('food_weights_production_unique')
			.on(table.foodId, table.unitId)
			.where(sql`${table.status} = 'in_production'`),
		index('food_weights_food_idx').on(table.foodId),
		check('food_weights_grams_positive', sql`${table.grams} > 0`),
		...catalogConstraints('food_weights', table)
	]
);

export const userFoodPreferences = sqliteTable(
	'user_food_preferences',
	{
		id: text('id').primaryKey(),
		workosUserId: text('workos_user_id')
			.notNull()
			.references(() => users.workosUserId, { onDelete: 'cascade' }),
		foodId: text('food_id')
			.notNull()
			.references(() => foods.id, { onDelete: 'cascade' }),
		/** The name of a food that a household keeps to itself. It outlives that household (spec §4.3). */
		foodName: text('food_name'),
		preference: text('preference', { enum: foodPreferenceValues }).notNull(),
		reason: text('reason'),
		...mutableColumns()
	},
	(table) => [
		uniqueIndex('user_food_preferences_user_food_unique').on(table.workosUserId, table.foodId),
		enumCheck('user_food_preferences_preference_check', table.preference, foodPreferenceValues)
	]
);

/** The catalog name and unit someone prefers for one food. */
const foodDisplayColumns = () => ({
	foodId: text('food_id')
		.notNull()
		.references(() => foods.id, { onDelete: 'cascade' }),
	locale: text('locale').notNull(),
	preferredFoodAliasId: text('preferred_food_alias_id').references(() => foodAliases.id, {
		onDelete: 'set null'
	}),
	preferredMeasureUnitId: text('preferred_measure_unit_id'),
	preferredMeasureBaseUnitId: text('preferred_measure_base_unit_id'),
	...mutableColumns()
});

export const userFoodDisplayPreferences = sqliteTable(
	'user_food_display_overrides',
	{
		id: text('id').primaryKey(),
		workosUserId: text('workos_user_id')
			.notNull()
			.references(() => users.workosUserId, { onDelete: 'cascade' }),
		...foodDisplayColumns()
	},
	(table) => [
		uniqueIndex('user_food_display_preferences_unique').on(
			table.workosUserId,
			table.foodId,
			table.locale
		),
		foreignKey({
			columns: [table.preferredMeasureUnitId, table.preferredMeasureBaseUnitId],
			foreignColumns: [units.id, units.baseUnitId],
			name: 'user_food_display_preferences_measure_fk'
		}).onDelete('set null'),
		check(
			'user_food_display_preferences_measure_pair_check',
			nullablePair(table.preferredMeasureUnitId, table.preferredMeasureBaseUnitId)
		)
	]
);

export const householdFoodDisplayPreferences = sqliteTable(
	'household_food_display_overrides',
	{
		id: text('id').primaryKey(),
		householdId: text('household_id')
			.notNull()
			.references(() => households.householdId, { onDelete: 'cascade' }),
		...foodDisplayColumns()
	},
	(table) => [
		uniqueIndex('household_food_display_preferences_unique').on(
			table.householdId,
			table.foodId,
			table.locale
		),
		foreignKey({
			columns: [table.preferredMeasureUnitId, table.preferredMeasureBaseUnitId],
			foreignColumns: [units.id, units.baseUnitId],
			name: 'household_food_display_preferences_measure_fk'
		}).onDelete('set null'),
		check(
			'household_food_display_preferences_measure_pair_check',
			nullablePair(table.preferredMeasureUnitId, table.preferredMeasureBaseUnitId)
		)
	]
);

/**
 * One unit someone uses, and the catalog name they prefer for it. A person has a row for each unit
 * they use of a kind (tsp, tbsp and cup), and readers pick the one that fits the amount.
 */
const unitDisplayColumns = () => ({
	baseUnitId: text('base_unit_id').notNull(),
	locale: text('locale').notNull(),
	preferredUnitId: text('preferred_unit_id').notNull(),
	preferredUnitAliasId: text('preferred_unit_alias_id').references(() => unitAliases.id, {
		onDelete: 'set null'
	}),
	...mutableColumns()
});

export const userUnitDisplayPreferences = sqliteTable(
	'user_unit_display_overrides',
	{
		id: text('id').primaryKey(),
		workosUserId: text('workos_user_id')
			.notNull()
			.references(() => users.workosUserId, { onDelete: 'cascade' }),
		...unitDisplayColumns()
	},
	(table) => [
		uniqueIndex('user_unit_display_preferences_unique').on(
			table.workosUserId,
			table.locale,
			table.preferredUnitId
		),
		foreignKey({
			columns: [table.preferredUnitId, table.baseUnitId],
			foreignColumns: [units.id, units.baseUnitId],
			name: 'user_unit_display_preferences_preferred_unit_fk'
		}).onDelete('cascade')
	]
);

export const householdUnitDisplayPreferences = sqliteTable(
	'household_unit_display_overrides',
	{
		id: text('id').primaryKey(),
		householdId: text('household_id')
			.notNull()
			.references(() => households.householdId, { onDelete: 'cascade' }),
		...unitDisplayColumns()
	},
	(table) => [
		uniqueIndex('household_unit_display_preferences_unique').on(
			table.householdId,
			table.locale,
			table.preferredUnitId
		),
		foreignKey({
			columns: [table.preferredUnitId, table.baseUnitId],
			foreignColumns: [units.id, units.baseUnitId],
			name: 'household_unit_display_preferences_preferred_unit_fk'
		}).onDelete('cascade')
	]
);
