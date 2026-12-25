import { Schema } from 'effect';

import { CatalogStatusSchema, FoodPreferenceValueSchema } from '$lib/domain/taxonomy/schema.js';

const UnitConversionSchema = Schema.Struct({
	baseUnitId: Schema.String,
	toBaseFactor: Schema.Number,
	toBaseOffset: Schema.Number
});
export type UnitConversion = typeof UnitConversionSchema.Type;

/** What a unit is called when someone reads an amount in it. */
const UnitLabelSchema = Schema.Struct({
	one: Schema.String,
	other: Schema.String,
	locale: Schema.String,
	/** The person or household picked this name, so it replaces the recipe's own word too. */
	chosen: Schema.Boolean
});

/** The units of one family that a person or household uses, the main one first. */
const UnitChoiceSchema = Schema.Struct({
	unitIds: Schema.Array(Schema.String),
	chosenBy: Schema.Literal('person', 'household')
});

const FoodMeasuresSchema = Schema.Struct({
	/** The name the person or household picked. */
	name: Schema.NullOr(Schema.String),
	/** The unit the person or household measures this food in. */
	preferredUnitId: Schema.NullOr(Schema.String),
	/** The unit the catalog measures this food in. */
	defaultUnitId: Schema.NullOr(Schema.String),
	weights: Schema.Array(Schema.Struct({ unitId: Schema.String, grams: Schema.Number }))
});
export type FoodMeasures = typeof FoodMeasuresSchema.Type;

const byId = <A, I>(value: Schema.Schema<A, I>) => Schema.Record({ key: Schema.String, value });

/**
 * How one person reads amounts, resolved from the catalog and preference tables: their own choice
 * wins over the household's, then the region of `locale` decides.
 */
export const EffectiveTaxonomyPreferencesSchema = Schema.Struct({
	locale: Schema.String,
	units: byId(UnitConversionSchema),
	/** Every unit name in every language, to find amounts in recipe text. */
	unitNames: Schema.Array(
		Schema.Struct({
			id: Schema.String,
			alias: Schema.String,
			pluralAlias: Schema.NullOr(Schema.String),
			locale: Schema.String,
			status: CatalogStatusSchema
		})
	),
	unitLabels: byId(UnitLabelSchema),
	/** Chosen units by family. A family without a choice uses `regionalUnits`. */
	unitChoices: byId(UnitChoiceSchema),
	regionalUnits: byId(Schema.Array(Schema.String)),
	/** Only the foods that have a weight, a default unit, or a choice of name or unit. */
	foods: byId(FoodMeasuresSchema),
	foodPreferences: byId(
		Schema.Struct({
			preference: FoodPreferenceValueSchema,
			reason: Schema.optional(Schema.String)
		})
	)
});
export type EffectiveTaxonomyPreferences = typeof EffectiveTaxonomyPreferencesSchema.Type;

/** The part of the preferences that amounts and temperatures are shown with. */
export type MeasurePreferences = Omit<EffectiveTaxonomyPreferences, 'foodPreferences'>;

export const emptyTaxonomyPreferences = (locale = 'en-US'): EffectiveTaxonomyPreferences => ({
	locale,
	units: {},
	unitNames: [],
	unitLabels: {},
	unitChoices: {},
	regionalUnits: {},
	foods: {},
	foodPreferences: {}
});
