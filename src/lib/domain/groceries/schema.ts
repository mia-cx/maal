import { Schema } from 'effect';

import {
	DomainIdSchema,
	MutableAggregateFields,
	UtcInstantSchema
} from '$lib/domain/contracts/primitives.js';

/** The household records behind the grocery list and what is at home (spec §5.6). */
export const GROCERY_ENTITY_KINDS = ['groceryMark', 'groceryItem', 'pantryItem'] as const;
export type GroceryEntityKind = (typeof GROCERY_ENTITY_KINDS)[number];

export const isGroceryEntityKind = (kind: string): kind is GroceryEntityKind =>
	(GROCERY_ENTITY_KINDS as readonly string[]).includes(kind);

const NonEmptyStringSchema = Schema.String.pipe(Schema.minLength(1));
const NullableIdSchema = Schema.NullOr(NonEmptyStringSchema);
const NullableAmountSchema = Schema.NullOr(
	Schema.Number.pipe(Schema.finite(), Schema.greaterThan(0))
);

export const groceryMarkKindValues = ['purchase', 'choice'] as const;
export const groceryMarkActionValues = ['bought', 'home', 'list', 'removed', 'undone'] as const;

/**
 * What someone did with a food that one meal needs. The list itself is never stored: it is worked
 * out from the plan, and these records say what of it is done.
 *
 * One record is about one meal, one food and one unit, and never says anything about another. A
 * `purchase` is all that was bought of it, and a `choice` is what someone answered instead. What they
 * mean together is written down once, above `boughtFor` in `list.ts`.
 *
 * The two are apart so that a tick on one phone never overwrites an answer on another. The ID comes
 * from the meal, food, unit and kind, so two phones that tick the same thing make the same record.
 * Taking something back is `undone`, not a deletion, because a deleted record refuses a tick that was
 * made offline hours ago (spec §8.5).
 */
export const GroceryMarkSchema = Schema.Struct({
	...MutableAggregateFields,
	id: DomainIdSchema,
	householdId: NonEmptyStringSchema,
	/** The meal can be gone. What was bought for it stays. */
	mealId: DomainIdSchema,
	foodId: NullableIdSchema,
	/** What the list called it: the only name of an ingredient without a known food. */
	label: NonEmptyStringSchema,
	kind: Schema.Literal(...groceryMarkKindValues),
	action: Schema.Literal(...groceryMarkActionValues),
	/** For the whole meal, in `unitId`. Null when the recipe gives no amount. */
	quantity: NullableAmountSchema,
	/** The base unit of the recipe's unit. */
	unitId: NullableIdSchema,
	/** The recipe's own word for a unit that is not in the catalog. */
	unitLabel: NullableIdSchema
}).pipe(
	Schema.filter(
		({ kind, action }) => action === 'undone' || (kind === 'purchase') === (action === 'bought'),
		{ message: () => 'A grocery mark has an action of the other kind.' }
	)
);
export type GroceryMark = typeof GroceryMarkSchema.Type;

/** Something a person put on the list. It stays there until someone buys or removes it. */
export const GroceryItemSchema = Schema.Struct({
	...MutableAggregateFields,
	id: DomainIdSchema,
	householdId: NonEmptyStringSchema,
	foodId: NullableIdSchema,
	/** What someone typed, without the amount when that could be read. */
	label: NonEmptyStringSchema,
	quantity: NullableAmountSchema,
	unitId: NullableIdSchema,
	boughtAt: Schema.NullOr(UtcInstantSchema)
});
export type GroceryItem = typeof GroceryItemSchema.Type;

export const pantryStatusValues = ['have', 'low', 'out'] as const;
export type PantryStatus = (typeof pantryStatusValues)[number];
export const pantryPlaceValues = ['pantry', 'fridge', 'freezer'] as const;
export type PantryPlace = (typeof pantryPlaceValues)[number];

/** A food the household keeps at home. One per household and food. */
export const PantryItemSchema = Schema.Struct({
	...MutableAggregateFields,
	id: DomainIdSchema,
	householdId: NonEmptyStringSchema,
	foodId: NonEmptyStringSchema,
	status: Schema.Literal(...pantryStatusValues),
	place: Schema.Literal(...pantryPlaceValues),
	/** Only where someone wants an amount. Null means "have it, however much". */
	quantity: NullableAmountSchema,
	unitId: NullableIdSchema,
	/** When someone noted the amount. What meals cooked since then used is taken off it. */
	countedAt: Schema.NullOr(UtcInstantSchema),
	/** When someone last bought it because it was running low or out. */
	boughtAt: Schema.NullOr(UtcInstantSchema)
}).pipe(
	Schema.filter(({ quantity, countedAt }) => (quantity === null) === (countedAt === null), {
		message: () => 'An amount at home needs the time someone noted it.'
	})
);
export type PantryItem = typeof PantryItemSchema.Type;

export const GrocerySchemas = {
	groceryMark: GroceryMarkSchema,
	groceryItem: GroceryItemSchema,
	pantryItem: PantryItemSchema
} as const;

/** The device's stores of these records, which every path that copies or deletes a household needs. */
export const GROCERY_STORES = ['groceryMarks', 'groceryItems', 'pantryItems'] as const;
export type GroceryStore = (typeof GROCERY_STORES)[number];
