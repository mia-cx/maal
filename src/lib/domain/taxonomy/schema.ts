import { Schema } from 'effect';

import {
	DomainIdSchema,
	LocaleSchema,
	MutableAggregateFields,
	isOptionalPair,
	type ScopeKind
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
 * `householdId` is set on a row that a household keeps to itself. Records written before the field
 * existed are shared.
 */
const CatalogFields = {
	...MutableAggregateFields,
	id: NonEmptyStringSchema,
	status: CatalogStatusSchema,
	source: CatalogSourceSchema,
	submittedByUserId: Schema.NullOr(NonEmptyStringSchema),
	householdId: Schema.optionalWith(Schema.NullOr(NonEmptyStringSchema), { default: () => null }),
	correctsId: Schema.NullOr(NonEmptyStringSchema)
} as const;

interface CatalogOwnership {
	readonly status: CatalogStatus;
	readonly submittedByUserId: string | null;
	readonly householdId: string | null;
	readonly correctsId: string | null;
}

const withCatalogRules = <A extends CatalogOwnership, I>(schema: Schema.Schema<A, I>) =>
	schema.pipe(
		Schema.filter((row) => row.correctsId === null || row.status === 'in_review', {
			message: () => 'A correction stays in review until it is applied to the row it corrects.'
		}),
		Schema.filter(
			(row) =>
				row.householdId === null ||
				(row.status === 'in_review' && row.submittedByUserId === null && row.correctsId === null),
			{ message: () => 'A household’s own row has no submitter and is never reviewed.' }
		)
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

export const UnitSchema = withCatalogRules(
	Schema.Struct({
		...CatalogFields,
		baseUnitId: NonEmptyStringSchema,
		toBaseFactor: PositiveNumberSchema,
		toBaseOffset: FiniteNumberSchema
	})
);
export type Unit = typeof UnitSchema.Type;

export const UnitAliasSchema = withCatalogRules(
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

export const FoodSchema = withCatalogRules(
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

export const FoodAliasSchema = withCatalogRules(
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
export const FoodWeightSchema = withCatalogRules(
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

/** Whether a catalog row came with the app: its ID is words, such as "olive_oil". Added rows have random IDs. */
export const isShippedId = (id: string): boolean => !Schema.is(DomainIdSchema)(id);

/** The person or household a catalog row belongs to, which is also the scope it syncs in. */
export interface CatalogOwner {
	readonly scopeKind: ScopeKind;
	readonly scopeId: string;
}

/**
 * Who a catalog row belongs to: the household that keeps it to itself, else the person who submitted
 * it. Null once nobody does. Takes stored rows too, which can lack `householdId`.
 */
export const catalogOwner = (row: {
	readonly submittedByUserId?: unknown;
	readonly householdId?: unknown;
}): CatalogOwner | null => {
	if (typeof row.householdId === 'string') {
		return { scopeKind: 'household', scopeId: row.householdId };
	}
	return typeof row.submittedByUserId === 'string'
		? { scopeKind: 'user', scopeId: row.submittedByUserId }
		: null;
};

export const sameCatalogOwner = (left: CatalogOwner | null, right: CatalogOwner | null): boolean =>
	left?.scopeKind === right?.scopeKind && left?.scopeId === right?.scopeId;

/**
 * Records from older apps, archives and recovery files can still have a `reason`, which can say
 * something about someone's health. Decoding drops it, so never read such a record without decoding.
 */
export const UserFoodPreferenceSchema = Schema.Struct({
	...MutableAggregateFields,
	id: DomainIdSchema,
	workosUserId: NonEmptyStringSchema,
	foodId: NonEmptyStringSchema,
	/**
	 * The name of a food that a household keeps to itself, for when that household is gone or this
	 * person leaves it. The Worker fills it in, and keeps it when a device sends none (spec §5.5).
	 */
	foodName: Schema.optional(Schema.NullOr(NonEmptyStringSchema)),
	/** The household that `foodName` comes from. It decides which agents may read the name. */
	foodHouseholdId: Schema.optional(Schema.NullOr(NonEmptyStringSchema)),
	preference: FoodPreferenceValueSchema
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
