import { Schema } from 'effect';

import {
	DomainIdSchema,
	LocaleSchema,
	MutableAggregateFields,
	isOptionalPair
} from '$lib/domain/contracts/primitives.js';

const NonEmptyStringSchema = Schema.String.pipe(Schema.minLength(1));
const FiniteNumberSchema = Schema.Number.pipe(Schema.filter(Number.isFinite));
const PositiveNumberSchema = FiniteNumberSchema.pipe(Schema.greaterThan(0));

export const CatalogStatusSchema = Schema.Literal('in_review', 'in_production');
export type CatalogStatus = typeof CatalogStatusSchema.Type;

export const CatalogSourceSchema = Schema.Literal('ai', 'reference', 'community');
export type CatalogSource = typeof CatalogSourceSchema.Type;

export const FoodPreferenceValueSchema = Schema.Literal(
	'favourite',
	'like',
	'dislike',
	'disallowed'
);
export type FoodPreferenceValue = typeof FoodPreferenceValueSchema.Type;

/**
 * Fields of every row in the shared catalog of foods, units, aliases, and food weights (spec §5.5).
 * `correctsId` names the row an `in_review` correction changes; approval updates that row in place.
 */
const CatalogFields = {
	...MutableAggregateFields,
	id: NonEmptyStringSchema,
	status: CatalogStatusSchema,
	source: CatalogSourceSchema,
	submittedByUserId: Schema.NullOr(NonEmptyStringSchema),
	correctsId: Schema.NullOr(NonEmptyStringSchema)
} as const;

const correctionIsInReview = <A extends { status: CatalogStatus; correctsId: string | null }, I>(
	schema: Schema.Schema<A, I>
) =>
	schema.pipe(
		Schema.filter((row) => row.correctsId === null || row.status === 'in_review', {
			message: () => 'A correction stays in review until it is applied to the row it corrects.'
		})
	);

const DefaultMeasureFields = {
	defaultMeasureUnitId: Schema.NullOr(NonEmptyStringSchema),
	defaultMeasureBaseUnitId: Schema.NullOr(NonEmptyStringSchema)
} as const;

const defaultMeasureIsPaired = {
	filter: (row: { defaultMeasureUnitId: string | null; defaultMeasureBaseUnitId: string | null }) =>
		isOptionalPair(row.defaultMeasureUnitId, row.defaultMeasureBaseUnitId),
	message: () => 'Default measure unit and base unit must both be set or both be null.'
};

export const UnitSchema = correctionIsInReview(
	Schema.Struct({
		...CatalogFields,
		baseUnitId: NonEmptyStringSchema,
		toBaseFactor: PositiveNumberSchema,
		toBaseOffset: FiniteNumberSchema
	})
);
export type Unit = typeof UnitSchema.Type;

export const UnitAliasSchema = correctionIsInReview(
	Schema.Struct({
		...CatalogFields,
		unitId: NonEmptyStringSchema,
		baseUnitId: NonEmptyStringSchema,
		alias: NonEmptyStringSchema,
		pluralAlias: Schema.NullOr(NonEmptyStringSchema),
		locale: LocaleSchema,
		sourceDomain: Schema.NullOr(NonEmptyStringSchema),
		defaultForLocale: Schema.Boolean
	}).pipe(
		Schema.filter((row) => row.sourceDomain === null || !row.defaultForLocale, {
			message: () => 'A domain-specific unit alias cannot be the locale default.'
		})
	)
);
export type UnitAlias = typeof UnitAliasSchema.Type;

export const FoodSchema = correctionIsInReview(
	Schema.Struct({
		...CatalogFields,
		...DefaultMeasureFields,
		/** Set when this food is a duplicate: readers show the food it names instead. */
		mergedIntoId: Schema.NullOr(NonEmptyStringSchema)
	}).pipe(
		Schema.filter(defaultMeasureIsPaired.filter, { message: defaultMeasureIsPaired.message }),
		Schema.filter((row) => row.mergedIntoId !== row.id, {
			message: () => 'A food cannot be merged into itself.'
		})
	)
);
export type Food = typeof FoodSchema.Type;

export const FoodAliasSchema = correctionIsInReview(
	Schema.Struct({
		...CatalogFields,
		...DefaultMeasureFields,
		foodId: NonEmptyStringSchema,
		alias: NonEmptyStringSchema,
		pluralAlias: Schema.NullOr(NonEmptyStringSchema),
		locale: LocaleSchema,
		sourceDomain: Schema.NullOr(NonEmptyStringSchema),
		defaultForLocale: Schema.Boolean
	}).pipe(
		Schema.filter(defaultMeasureIsPaired.filter, { message: defaultMeasureIsPaired.message }),
		Schema.filter((row) => row.sourceDomain === null || !row.defaultForLocale, {
			message: () => 'A domain-specific food alias cannot be the locale default.'
		})
	)
);
export type FoodAlias = typeof FoodAliasSchema.Type;

/** What one `unitId` of a food weighs: 1 cup of flour is 120 g, 1 clove of garlic is 5 g. */
export const FoodWeightSchema = correctionIsInReview(
	Schema.Struct({
		...CatalogFields,
		foodId: NonEmptyStringSchema,
		unitId: NonEmptyStringSchema,
		grams: PositiveNumberSchema
	})
);
export type FoodWeight = typeof FoodWeightSchema.Type;

export const CATALOG_ENTITY_KINDS = [
	'unit',
	'unitAlias',
	'food',
	'foodAlias',
	'foodWeight'
] as const;
export const CatalogEntityKindSchema = Schema.Literal(...CATALOG_ENTITY_KINDS);
export type CatalogEntityKind = typeof CatalogEntityKindSchema.Type;

export const CatalogSchemas = {
	unit: UnitSchema,
	unitAlias: UnitAliasSchema,
	food: FoodSchema,
	foodAlias: FoodAliasSchema,
	foodWeight: FoodWeightSchema
} as const satisfies Record<CatalogEntityKind, Schema.Schema.AnyNoContext>;
export type CatalogRow = (typeof CatalogSchemas)[CatalogEntityKind]['Type'];

export const isCatalogEntityKind = Schema.is(CatalogEntityKindSchema);

export const UserFoodPreferenceSchema = Schema.Struct({
	...MutableAggregateFields,
	id: DomainIdSchema,
	workosUserId: NonEmptyStringSchema,
	foodId: NonEmptyStringSchema,
	preference: FoodPreferenceValueSchema,
	reason: Schema.NullOr(NonEmptyStringSchema)
});
export type UserFoodPreference = typeof UserFoodPreferenceSchema.Type;

const FoodDisplayPreferenceFields = {
	...MutableAggregateFields,
	id: DomainIdSchema,
	foodId: NonEmptyStringSchema,
	locale: LocaleSchema,
	preferredFoodAliasId: Schema.NullOr(NonEmptyStringSchema),
	preferredMeasureUnitId: Schema.NullOr(NonEmptyStringSchema),
	preferredMeasureBaseUnitId: Schema.NullOr(NonEmptyStringSchema)
} as const;

const preferredMeasureIsPaired = {
	filter: (row: {
		preferredMeasureUnitId: string | null;
		preferredMeasureBaseUnitId: string | null;
	}) => isOptionalPair(row.preferredMeasureUnitId, row.preferredMeasureBaseUnitId),
	message: () => 'Preferred measure unit and base unit must both be set or both be null.'
};

export const UserFoodDisplayPreferenceSchema = Schema.Struct({
	workosUserId: NonEmptyStringSchema,
	...FoodDisplayPreferenceFields
}).pipe(
	Schema.filter(preferredMeasureIsPaired.filter, { message: preferredMeasureIsPaired.message })
);
export type UserFoodDisplayPreference = typeof UserFoodDisplayPreferenceSchema.Type;

export const HouseholdFoodDisplayPreferenceSchema = Schema.Struct({
	householdId: NonEmptyStringSchema,
	...FoodDisplayPreferenceFields
}).pipe(
	Schema.filter(preferredMeasureIsPaired.filter, { message: preferredMeasureIsPaired.message })
);
export type HouseholdFoodDisplayPreference = typeof HouseholdFoodDisplayPreferenceSchema.Type;

/** One unit someone uses of a family, and the catalog alias they prefer for it. */
const UnitDisplayPreferenceFields = {
	...MutableAggregateFields,
	id: DomainIdSchema,
	baseUnitId: NonEmptyStringSchema,
	locale: LocaleSchema,
	preferredUnitId: NonEmptyStringSchema,
	preferredUnitAliasId: Schema.NullOr(NonEmptyStringSchema)
} as const;

export const UserUnitDisplayPreferenceSchema = Schema.Struct({
	workosUserId: NonEmptyStringSchema,
	...UnitDisplayPreferenceFields
});
export type UserUnitDisplayPreference = typeof UserUnitDisplayPreferenceSchema.Type;

export const HouseholdUnitDisplayPreferenceSchema = Schema.Struct({
	householdId: NonEmptyStringSchema,
	...UnitDisplayPreferenceFields
});
export type HouseholdUnitDisplayPreference = typeof HouseholdUnitDisplayPreferenceSchema.Type;

export const TaxonomyPreferenceSchemas = {
	userFoodPreference: UserFoodPreferenceSchema,
	userFoodDisplayPreference: UserFoodDisplayPreferenceSchema,
	householdFoodDisplayPreference: HouseholdFoodDisplayPreferenceSchema,
	userUnitDisplayPreference: UserUnitDisplayPreferenceSchema,
	householdUnitDisplayPreference: HouseholdUnitDisplayPreferenceSchema
} as const;

export const TaxonomyEditableSchemas = { ...CatalogSchemas, ...TaxonomyPreferenceSchemas } as const;
export type TaxonomyEditableEntityKind = keyof typeof TaxonomyEditableSchemas;

export const TaxonomySnapshotSchema = Schema.Struct({
	foods: Schema.Array(FoodSchema),
	foodAliases: Schema.Array(FoodAliasSchema),
	foodWeights: Schema.Array(FoodWeightSchema),
	units: Schema.Array(UnitSchema),
	unitAliases: Schema.Array(UnitAliasSchema),
	userFoodPreferences: Schema.Array(UserFoodPreferenceSchema),
	userFoodDisplayPreferences: Schema.Array(UserFoodDisplayPreferenceSchema),
	householdFoodDisplayPreferences: Schema.Array(HouseholdFoodDisplayPreferenceSchema),
	userUnitDisplayPreferences: Schema.Array(UserUnitDisplayPreferenceSchema),
	householdUnitDisplayPreferences: Schema.Array(HouseholdUnitDisplayPreferenceSchema)
});
export type TaxonomySnapshot = typeof TaxonomySnapshotSchema.Type;
