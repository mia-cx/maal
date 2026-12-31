import { Schema } from 'effect';

import { UtcInstantSchema } from '$lib/domain/contracts/primitives.js';
import {
	GroceryItemSchema,
	GroceryMarkSchema,
	PantryItemSchema
} from '$lib/domain/groceries/schema.js';
import { HouseholdApplianceSchema, HouseholdSchema } from '$lib/domain/household/contracts.js';
import {
	MealAggregateSchema,
	MealCheckInSchema,
	RecipeFollowingMealSchema
} from '$lib/domain/meals/schema.js';
import { RecipeAggregateSchema } from '$lib/domain/recipes/schema.js';
import { RecipeVersionSchema } from '$lib/domain/recipes/versions.js';
import {
	FoodAliasSchema,
	FoodSchema,
	FoodWeightSchema,
	HouseholdFoodDisplayPreferenceSchema,
	HouseholdUnitDisplayPreferenceSchema,
	UnitAliasSchema,
	UnitSchema,
	UserFoodDisplayPreferenceSchema,
	UserFoodPreferenceSchema,
	UserUnitDisplayPreferenceSchema
} from '$lib/domain/taxonomy/schema.js';

/** Versions 1 and 2 were written by pre-launch staging builds and cannot be read. */
export const PORTABLE_ARCHIVE_FORMAT_VERSION = 3 as const;
export const PORTABLE_FILE_VERSION = 1 as const;

const FileVersionFields = { version: Schema.Literal(PORTABLE_FILE_VERSION) } as const;
export const PortableHouseholdSchema = HouseholdSchema.pipe(Schema.omit('conflictClocks'));
export const PortableHouseholdApplianceSchema = HouseholdApplianceSchema.pipe(
	Schema.omit('conflictClocks')
);
export const PortableRecipeSchema = RecipeAggregateSchema.pipe(Schema.omit('conflictClocks'));
/** Either meal kind as stored: a meal copy, or a recipe-following meal's reference (spec §9). */
export const PortableMealSchema = Schema.Union(
	MealAggregateSchema.pipe(Schema.omit('conflictClocks')),
	RecipeFollowingMealSchema.pipe(Schema.omit('conflictClocks'))
);
export const PortableMealCheckInSchema = MealCheckInSchema.pipe(Schema.omit('conflictClocks'));
const PortableUserFoodPreferenceSchema = UserFoodPreferenceSchema.pipe(
	Schema.omit('conflictClocks')
);
const PortableUserFoodDisplayPreferenceSchema = UserFoodDisplayPreferenceSchema.pipe(
	Schema.omit('conflictClocks')
);
const PortableHouseholdFoodDisplayPreferenceSchema = HouseholdFoodDisplayPreferenceSchema.pipe(
	Schema.omit('conflictClocks')
);
const PortableUserUnitDisplayPreferenceSchema = UserUnitDisplayPreferenceSchema.pipe(
	Schema.omit('conflictClocks')
);
const PortableHouseholdUnitDisplayPreferenceSchema = HouseholdUnitDisplayPreferenceSchema.pipe(
	Schema.omit('conflictClocks')
);

export const PortableUserAttributionSchema = Schema.Struct({
	workosUserId: Schema.String.pipe(Schema.minLength(1)),
	displayName: Schema.String.pipe(Schema.minLength(1)),
	profilePictureUrl: Schema.NullOr(Schema.String)
});

export const PortableManifestSchema = Schema.Struct({
	archiveFormatVersion: Schema.Literal(PORTABLE_ARCHIVE_FORMAT_VERSION),
	domainContractVersion: Schema.Number.pipe(Schema.int(), Schema.positive()),
	createdAt: UtcInstantSchema,
	exporterWorkosUserId: Schema.String.pipe(Schema.minLength(1)),
	appVersion: Schema.String.pipe(Schema.minLength(1)),
	globalTaxonomySeedVersion: Schema.Number.pipe(Schema.int(), Schema.nonNegative()),
	files: Schema.Array(
		Schema.Struct({
			name: Schema.String,
			bytes: Schema.Number.pipe(Schema.int(), Schema.nonNegative()),
			count: Schema.Number.pipe(Schema.int(), Schema.nonNegative())
		})
	)
});

export const PortableUsersFileSchema = Schema.Struct({
	...FileVersionFields,
	users: Schema.Array(PortableUserAttributionSchema)
});

export const PortableHouseholdsFileSchema = Schema.Struct({
	...FileVersionFields,
	households: Schema.Array(PortableHouseholdSchema),
	appliances: Schema.Array(PortableHouseholdApplianceSchema)
});

export const PortableRecipesFileSchema = Schema.Struct({
	...FileVersionFields,
	recipes: Schema.Array(PortableRecipeSchema)
});

export const PortableMealsFileSchema = Schema.Struct({
	...FileVersionFields,
	meals: Schema.Array(PortableMealSchema)
});

export const PortableCheckInsFileSchema = Schema.Struct({
	...FileVersionFields,
	checkIns: Schema.Array(PortableMealCheckInSchema)
});

export const PortableTaxonomyFileSchema = Schema.Struct({
	...FileVersionFields,
	globalSeedVersion: Schema.Number.pipe(Schema.int(), Schema.nonNegative()),
	/** Rows still in review. What is in production ships with the app (§9). */
	units: Schema.Array(UnitSchema.pipe(Schema.omit('conflictClocks'))),
	unitAliases: Schema.Array(UnitAliasSchema.pipe(Schema.omit('conflictClocks'))),
	foods: Schema.Array(FoodSchema.pipe(Schema.omit('conflictClocks'))),
	foodAliases: Schema.Array(FoodAliasSchema.pipe(Schema.omit('conflictClocks'))),
	foodWeights: Schema.Array(FoodWeightSchema.pipe(Schema.omit('conflictClocks')))
});

export const PortablePreferencesFileSchema = Schema.Struct({
	...FileVersionFields,
	userFoodPreferences: Schema.Array(PortableUserFoodPreferenceSchema),
	userFoodDisplayPreferences: Schema.Array(PortableUserFoodDisplayPreferenceSchema),
	householdFoodDisplayPreferences: Schema.Array(PortableHouseholdFoodDisplayPreferenceSchema),
	userUnitDisplayPreferences: Schema.Array(PortableUserUnitDisplayPreferenceSchema),
	householdUnitDisplayPreferences: Schema.Array(PortableHouseholdUnitDisplayPreferenceSchema)
});

export const PortableDeletedRecipesFileSchema = PortableRecipesFileSchema;

/** The versions of the exported recipes, which their recipe-following meals resolve among (§9). */
export const PortableRecipeVersionsFileSchema = Schema.Struct({
	...FileVersionFields,
	versions: Schema.Array(
		Schema.Struct({
			...RecipeVersionSchema.fields,
			recipe: Schema.NullOr(PortableRecipeSchema)
		}).pipe(Schema.omit('conflictClocks'))
	)
});

/** The grocery list and what is at home (spec §5.6). */
export const PortableGroceriesFileSchema = Schema.Struct({
	...FileVersionFields,
	marks: Schema.Array(GroceryMarkSchema.pipe(Schema.omit('conflictClocks'))),
	items: Schema.Array(GroceryItemSchema.pipe(Schema.omit('conflictClocks'))),
	pantry: Schema.Array(PantryItemSchema.pipe(Schema.omit('conflictClocks')))
});

export const PortableDetachedHouseholdsFileSchema = Schema.Struct({
	...FileVersionFields,
	households: Schema.Array(
		Schema.Struct({
			householdId: Schema.String,
			detachedAt: Schema.NullOr(UtcInstantSchema),
			denialCode: Schema.NullOr(Schema.String)
		})
	)
});

export type PortableManifest = typeof PortableManifestSchema.Type;
export type PortableUsersFile = typeof PortableUsersFileSchema.Type;
export type PortableHouseholdsFile = typeof PortableHouseholdsFileSchema.Type;
export type PortableRecipesFile = typeof PortableRecipesFileSchema.Type;
export type PortableMealsFile = typeof PortableMealsFileSchema.Type;
export type PortableCheckInsFile = typeof PortableCheckInsFileSchema.Type;
export type PortableTaxonomyFile = typeof PortableTaxonomyFileSchema.Type;
export type PortablePreferencesFile = typeof PortablePreferencesFileSchema.Type;
export type PortableDetachedHouseholdsFile = typeof PortableDetachedHouseholdsFileSchema.Type;
export type PortableRecipeVersionsFile = typeof PortableRecipeVersionsFileSchema.Type;
export type PortableGroceriesFile = typeof PortableGroceriesFileSchema.Type;

export interface PortableArchive {
	readonly manifest: PortableManifest;
	readonly users: PortableUsersFile;
	readonly households: PortableHouseholdsFile;
	readonly recipes: PortableRecipesFile;
	readonly meals: PortableMealsFile;
	readonly checkIns: PortableCheckInsFile;
	readonly taxonomy: PortableTaxonomyFile;
	readonly preferences: PortablePreferencesFile;
	readonly deletedRecipes?: PortableRecipesFile;
	readonly detachedHouseholds?: PortableDetachedHouseholdsFile;
	/** Absent from archives written before recipe versions existed. */
	readonly recipeVersions?: PortableRecipeVersionsFile;
	/** Absent when there are none, and from archives written before the grocery list existed. */
	readonly groceries?: PortableGroceriesFile;
	/** The uploaded pictures its recipes and meals show, by ID. Each one is a file of its own. */
	readonly pictures?: ReadonlyMap<string, Blob>;
}
