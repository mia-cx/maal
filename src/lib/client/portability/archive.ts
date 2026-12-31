import {
	BlobReader,
	BlobWriter,
	TextReader,
	TextWriter,
	Uint8ArrayWriter,
	ZipReader,
	ZipWriter,
	configure,
	type Entry
} from '@zip.js/zip.js';
import type { Table } from 'dexie';
import { Schema } from 'effect';

import {
	catalogIdsInUse,
	catalogViewer,
	collectCatalogIds,
	knownFoodDisplay,
	knownGroceries,
	knownUnitDisplay,
	unlinkUnknownRows
} from '$lib/client/local/catalog-usage.js';
import type { LocalStoreName, MaalDatabase } from '$lib/client/local/database.js';
import { decodeRowsInParts, isDeletedRow } from '$lib/client/local/decode-rows.js';
import { mapInParts } from '$lib/client/local/in-parts.js';
import { PortableArchiveError } from '$lib/domain/contracts/errors.js';
import {
	GROCERY_STORES,
	GroceryItemSchema,
	GroceryMarkSchema,
	PantryItemSchema
} from '$lib/domain/groceries/schema.js';
import {
	MAX_PICTURE_BYTES,
	isPictureId,
	pictureType,
	uploadedPictureId
} from '$lib/domain/pictures.js';
import { shippedAliasLanguage } from '$lib/domain/taxonomy/seed/shipped.js';
import { GLOBAL_TAXONOMY_SEED_VERSION } from '$lib/domain/taxonomy/seed/version.js';
import {
	PORTABLE_ARCHIVE_FORMAT_VERSION,
	PORTABLE_FILE_VERSION,
	PortableCheckInsFileSchema,
	PortableDeletedRecipesFileSchema,
	PortableDetachedHouseholdsFileSchema,
	PortableGroceriesFileSchema,
	PortableHouseholdsFileSchema,
	PortableManifestSchema,
	PortableMealsFileSchema,
	PortablePreferencesFileSchema,
	PortableRecipeVersionsFileSchema,
	PortableRecipesFileSchema,
	PortableTaxonomyFileSchema,
	PortableUserAttributionSchema,
	PortableUsersFileSchema,
	type PortableArchive
} from '$lib/domain/portability/schema.js';
import { resolveMeal, resolveMealVersion } from '$lib/domain/meals/recipe-following.js';
import {
	MealCheckInSchema,
	StoredMealSchema,
	isLiveMeal,
	isRecipeFollowingMeal,
	type LiveMeal,
	type MealCheckIn,
	type StoredMeal
} from '$lib/domain/meals/schema.js';
import {
	StoredRecipeSchema,
	isRecipeAggregate,
	type StoredRecipe
} from '$lib/domain/recipes/schema.js';
import { RecipeVersionSchema, type RecipeVersion } from '$lib/domain/recipes/versions.js';
import { isShippedId, type CatalogRow } from '$lib/domain/taxonomy/schema.js';

configure({ useWebWorkers: false });

export const MAX_COMPRESSED_ARCHIVE_BYTES = 256 * 1024 * 1024;
export const MAX_UNCOMPRESSED_ARCHIVE_BYTES = 512 * 1024 * 1024;
export const MAX_JSON_ENTRY_BYTES = 128 * 1024 * 1024;
/** Kept free for the ZIP's own index and the manifest's lines about pictures. */
const ARCHIVE_INDEX_BYTES = 4 * 1024 * 1024;

export const REQUIRED_PORTABLE_ENTRY_NAMES = [
	'manifest.json',
	'users.json',
	'households.json',
	'recipes.json',
	'meals.json',
	'check-ins.json',
	'taxonomy.json',
	'preferences.json'
] as const;

export const OPTIONAL_PORTABLE_ENTRY_NAMES = [
	'deleted-recipes.json',
	'detached-households.json',
	'recipe-versions.json',
	'groceries.json'
] as const;

export const KNOWN_PORTABLE_ENTRY_NAMES = [
	...REQUIRED_PORTABLE_ENTRY_NAMES,
	...OPTIONAL_PORTABLE_ENTRY_NAMES
] as const;

type PortableEntryName = (typeof KNOWN_PORTABLE_ENTRY_NAMES)[number];
const knownEntryNames = new Set<string>(KNOWN_PORTABLE_ENTRY_NAMES);
const textEncoder = new TextEncoder();

const pictureEntryName = (id: string, { type }: Blob): string =>
	`picture-${id}.${type === 'image/webp' ? 'webp' : 'jpg'}`;

const pictureEntryId = (name: string): string | undefined => {
	const id = /^picture-(.+)\.(?:webp|jpg)$/.exec(name)?.[1];
	return id && isPictureId(id) ? id : undefined;
};

const archiveError = (
	code: PortableArchiveError['code'],
	operation: string,
	message: string
): PortableArchiveError => new PortableArchiveError({ code, operation, message });

const decode = <A, I>(schema: Schema.Schema<A, I>, value: unknown, operation: string): A => {
	try {
		return Schema.decodeUnknownSync(schema)(value);
	} catch {
		throw archiveError(
			'invalid_content',
			operation,
			`${operation}: the archive content did not match its contract.`
		);
	}
};

/** Records that one step of `decodeFile` takes. */
const FILE_PART_ROWS = 10;

/**
 * `decode` for a whole archive file, which can hold years of meals, without stopping the page. It
 * decodes a few rows of a list at a time, each time as a file with only those rows.
 */
const decodeFile = async <A extends object, I>(
	schema: Schema.Schema<A, I>,
	file: unknown,
	operation: string
): Promise<A> => {
	const lists = Object.entries(file ?? {}).filter((entry): entry is [string, unknown[]] =>
		Array.isArray(entry[1])
	);
	const empty = {
		...(file as object),
		...Object.fromEntries(lists.map(([name]) => [name, []]))
	};
	const decoded = { ...decode(schema, empty, operation) } as Record<string, unknown>;
	for (const [name, rows] of lists) {
		const parts = Array.from({ length: Math.ceil(rows.length / FILE_PART_ROWS) }, (_, index) =>
			rows.slice(index * FILE_PART_ROWS, (index + 1) * FILE_PART_ROWS)
		);
		const parsed = await mapInParts(
			parts,
			(part) =>
				(decode(schema, { ...empty, [name]: part }, operation) as Record<string, unknown>)[name]
		);
		// The schema drops a list it does not know.
		if (name in decoded) decoded[name] = parsed.flat();
	}
	// Every list was decoded with its own schema, a few rows at a time.
	return decoded as A;
};

const parseJson = (source: string, name: string): unknown => {
	try {
		return JSON.parse(source);
	} catch {
		throw archiveError('invalid_content', `parse ${name}`, `${name} is not valid JSON.`);
	}
};

const jsonText = (value: unknown): string => JSON.stringify(value);

const withoutConflictClocks = <A extends { conflictClocks: unknown }>(
	record: A
): Omit<A, 'conflictClocks'> => {
	const { conflictClocks, ...portable } = record;
	void conflictClocks;
	return portable;
};

const fileCount = (value: unknown): number => {
	if (typeof value !== 'object' || value === null) return 0;
	return Object.values(value).reduce(
		(total, field) => total + (Array.isArray(field) ? field.length : 0),
		0
	);
};

const portableUserRows = <A extends { workosUserId: string; conflictClocks: unknown }>(
	rows: readonly A[],
	workosUserId: string
): Omit<A, 'conflictClocks'>[] =>
	rows.filter((row) => row.workosUserId === workosUserId).map(withoutConflictClocks);

const portableHouseholdRows = <A extends { householdId: string; conflictClocks: unknown }>(
	rows: readonly A[],
	householdIds: ReadonlySet<string>
): Omit<A, 'conflictClocks'>[] =>
	rows.filter((row) => householdIds.has(row.householdId)).map(withoutConflictClocks);

export interface PortableExportOptions {
	readonly appVersion?: string;
	readonly createdAt?: `${string}Z`;
	/** Called with how many of the exporter's records are not in the archive because of damage. */
	readonly onLeftOut?: (count: number) => void;
	/** Called with how many pictures did not fit or are not on this device yet. */
	readonly onPicturesLeftOut?: (count: number) => void;
}

/** Local stores an archive is built from. Profiles contribute only their display attribution. */
export const PORTABLE_SOURCE_STORES = [
	'memberships',
	'households',
	'householdAppliances',
	'recipes',
	'recipeVersions',
	'meals',
	'mealCheckIns',
	...GROCERY_STORES,
	'pictures',
	'userAttributions',
	'units',
	'unitAliases',
	'foods',
	'foodAliases',
	'foodWeights',
	'userFoodPreferences',
	'userFoodDisplayPreferences',
	'householdFoodDisplayPreferences',
	'userUnitDisplayPreferences',
	'householdUnitDisplayPreferences'
] as const satisfies readonly LocalStoreName[];

type PortableSourceStore = (typeof PORTABLE_SOURCE_STORES)[number];
type StoreRow<K extends PortableSourceStore> =
	MaalDatabase[K] extends Table<infer Row, string> ? Row : never;

/** Every row of each source store, as the live database returns them. */
type StoredSource = { readonly [K in PortableSourceStore]: readonly StoreRow<K>[] };

/**
 * What an archive is built from. Years of recipes and meals take seconds to decode, so that happens
 * once, before they get here.
 */
export type PortableSource = Omit<
	StoredSource,
	'recipes' | 'recipeVersions' | 'meals' | 'mealCheckIns'
> & {
	readonly recipes: readonly StoredRecipe[];
	readonly recipeVersions: readonly RecipeVersion[];
	readonly meals: readonly StoredMeal[];
	readonly mealCheckIns: readonly MealCheckIn[];
};

export type PortableUserAttribution = typeof PortableUserAttributionSchema.Type;

/** The households whose content `exporterId` can export: those they did not lose for good. */
const exporterMemberships = (source: Pick<PortableSource, 'memberships'>, exporterId: string) =>
	source.memberships.filter(
		({ workosUserId, status }) => workosUserId === exporterId && status !== 'revoked'
	);

/**
 * The recipes an archive of `exporterId` holds with all their versions (spec §9): the exporter's
 * own, live or deleted. A purged recipe is only a tombstone, so the archive holds neither it nor
 * its versions.
 */
const exportedRecipes = (source: Pick<PortableSource, 'recipes'>, exporterId: string) =>
	source.recipes.filter(({ ownerUserId }) => ownerUserId === exporterId).filter(isRecipeAggregate);

/**
 * The live meals `exporterId` can see in `source`, as an archive holds them (spec §9). A
 * recipe-following meal stays a reference only when the archive holds its recipe and the version
 * it resolves to: one of the exporter's recipes, in a household they still belong to. Every other
 * recipe-following meal goes out as a copy of the version it shows here. A meal whose version is
 * not on this device is left out, as every view leaves it out.
 */
export const exportedMeals = async (
	source: PortableSource,
	exporterId: string
): Promise<LiveMeal[]> => {
	const memberships = exporterMemberships(source, exporterId);
	const householdIds = new Set(memberships.map(({ householdId }) => householdId));
	const activeIn = new Set(
		memberships.filter(({ status }) => status === 'active').map(({ householdId }) => householdId)
	);
	const exportedRecipeIds = new Set(exportedRecipes(source, exporterId).map(({ id }) => id));
	const versionsByRecipe = Map.groupBy(source.recipeVersions, ({ recipeId }) => recipeId);
	const checkInsByMeal = Map.groupBy(source.mealCheckIns, ({ mealId }) => mealId);
	const timeZones = new Map(
		source.households.map(({ householdId, timezone }) => [householdId, timezone])
	);
	const visible = source.meals
		.filter(isLiveMeal)
		.filter(({ householdId, deletedAt }) => householdIds.has(householdId) && deletedAt === null);
	const exported = await mapInParts(visible, (meal): LiveMeal | null => {
		if (!isRecipeFollowingMeal(meal)) return meal;
		const context = {
			versions: versionsByRecipe.get(meal.sourceRecipeId) ?? [],
			checkIns: checkInsByMeal.get(meal.id) ?? [],
			timeZone: timeZones.get(meal.householdId) ?? null
		};
		const reference = exportedRecipeIds.has(meal.sourceRecipeId) && activeIn.has(meal.householdId);
		if (reference) return resolveMealVersion(meal, context) === null ? null : meal;
		return resolveMeal(meal, context);
	});
	return exported.filter((meal) => meal !== null);
};

/**
 * The catalog rows in review an archive holds: everything the `referring` records need, and what the
 * people in the exporter's households now have in review. A member's row about something the archive does
 * not hold, such as a name for a former member's food, stays out: it could not be restored. What a
 * household keeps to itself is there only when the archive holds that household. Rows in production
 * ship with the app, so they stay out too (spec §9).
 *
 * `isKnown` says whether the archive can restore a link to a row: it holds the row, or it ships. A
 * shipped row can be missing here, in a recovery or while a new version of the app installs it.
 */
const exportedCatalog = (
	source: PortableSource,
	exporterId: string,
	householdIds: ReadonlySet<string>,
	referring: readonly unknown[]
) => {
	const canPick = catalogViewer(exporterId, source.memberships);
	const catalog = [
		...source.units,
		...source.unitAliases,
		...source.foods,
		...source.foodAliases,
		...source.foodWeights
	].filter((row) => typeof row.householdId !== 'string' || householdIds.has(row.householdId));
	const needed = catalogIdsInUse(referring, catalog);
	const isOfMember = (row: CatalogRow) => row.status === 'in_review' && canPick(row);
	const available = new Set([
		...needed,
		...catalog
			.filter((row) => row.status === 'in_production' || isOfMember(row))
			.map(({ id }) => id)
	]);
	const refersToAvailable = (row: CatalogRow): boolean => {
		const references = new Set<string>();
		collectCatalogIds(row, references);
		// `source` holds the names people added. The device keeps the shipped ones apart.
		return [...references].every(
			(id) => available.has(id) || shippedAliasLanguage(id) !== undefined
		);
	};
	// Leaving a row out can leave another one without what it refers to.
	let before: number;
	do {
		before = available.size;
		for (const row of catalog) {
			if (isOfMember(row) && !needed.has(row.id) && !refersToAvailable(row)) {
				available.delete(row.id);
			}
		}
	} while (available.size < before);
	const held = new Set(
		catalog.filter((row) => row.status === 'in_review' && available.has(row.id)).map(({ id }) => id)
	);
	const inProduction = new Set(
		catalog.filter(({ status }) => status === 'in_production').map(({ id }) => id)
	);
	const exported = <T extends CatalogRow>(rows: readonly T[]) =>
		rows.filter(({ id }) => held.has(id)).map(withoutConflictClocks);
	return {
		isKnown: (id: string) => held.has(id) || inProduction.has(id) || isShippedId(id),
		rows: {
			units: exported(source.units),
			unitAliases: exported(source.unitAliases),
			foods: exported(source.foods),
			foodAliases: exported(source.foodAliases),
			foodWeights: exported(source.foodWeights)
		}
	};
};

/**
 * The uploaded pictures of the archived records, newest first, as far as they fit. Pictures don't
 * compress, so the uncompressed size of the rest is a safe measure of what is left.
 */
const exportedPictures = (
	source: Pick<PortableSource, 'pictures'>,
	records: readonly { readonly imageUrl?: string | null }[],
	otherBytes: number
): { pictures: Map<string, Blob>; leftOut: number } => {
	const wanted = new Set(records.flatMap(({ imageUrl }) => uploadedPictureId(imageUrl) ?? []));
	const stored = new Map(source.pictures.map(({ id, blob }) => [id, blob]));
	const pictures = new Map<string, Blob>();
	let left = MAX_COMPRESSED_ARCHIVE_BYTES - ARCHIVE_INDEX_BYTES - otherBytes;
	for (const id of [...wanted].toSorted((a, b) => b.localeCompare(a))) {
		const blob = stored.get(id);
		if (!blob || blob.size > left) continue;
		left -= blob.size;
		pictures.set(id, blob);
	}
	return { pictures, leftOut: wanted.size - pictures.size };
};

/**
 * Builds the archive of everything `exporter` can see in `source`. `localUsers` are this
 * device's profiles; their attribution wins over cached attributions of the same user.
 */
export const buildPortableArchive = async (
	source: PortableSource,
	exporter: PortableUserAttribution,
	localUsers: readonly PortableUserAttribution[],
	options: PortableExportOptions = {}
): Promise<PortableArchive> => {
	const exporterId = exporter.workosUserId;
	const memberships = exporterMemberships(source, exporterId);
	const householdIds = new Set(memberships.map(({ householdId }) => householdId));
	const households = source.households
		.filter(
			({ householdId, deletionState }) =>
				householdIds.has(householdId) && deletionState !== 'purged'
		)
		.map(withoutConflictClocks);
	const appliances = portableHouseholdRows(source.householdAppliances, householdIds);
	const recipes = exportedRecipes(source, exporterId);
	const exportedRecipeIds = new Set(recipes.map(({ id }) => id));
	const exportedVersions = source.recipeVersions.filter(({ recipeId }) =>
		exportedRecipeIds.has(recipeId)
	);
	const meals = await exportedMeals(source, exporterId);
	const mealIds = new Set(meals.map(({ id }) => id));
	// Only a meal exported as recipe-following resolves through a pin. Every other meal holds its
	// content, so its check-ins pin nothing. A pin whose version is not in the archive is dropped,
	// or the import would refuse it. That never moves the meal to another version: the pin that
	// decides has its version here, or the meal would not resolve and stay out.
	const followingMealIds = new Set(meals.filter(isRecipeFollowingMeal).map(({ id }) => id));
	const exportedVersionIds = new Set(exportedVersions.map(({ id }) => id));
	const checkIns = source.mealCheckIns
		.filter(
			(row) =>
				(row.mealId !== null && mealIds.has(row.mealId)) ||
				(row.mealId === null && row.reporterUserId === exporterId)
		)
		.map((row) =>
			row.mealId !== null &&
			followingMealIds.has(row.mealId) &&
			row.recipeVersionId !== null &&
			exportedVersionIds.has(row.recipeVersionId)
				? row
				: { ...row, recipeVersionId: null }
		);
	const storedPreferences = {
		userFoodPreferences: portableUserRows(source.userFoodPreferences, exporterId),
		userFoodDisplayPreferences: portableUserRows(source.userFoodDisplayPreferences, exporterId),
		householdFoodDisplayPreferences: portableHouseholdRows(
			source.householdFoodDisplayPreferences,
			householdIds
		),
		userUnitDisplayPreferences: portableUserRows(source.userUnitDisplayPreferences, exporterId),
		householdUnitDisplayPreferences: portableHouseholdRows(
			source.householdUnitDisplayPreferences,
			householdIds
		)
	};
	const storedGroceries = {
		marks: portableHouseholdRows(source.groceryMarks, householdIds),
		items: portableHouseholdRows(source.groceryItems, householdIds),
		pantry: portableHouseholdRows(source.pantryItems, householdIds)
	};
	const { isKnown, rows: catalogRows } = exportedCatalog(
		source,
		exporterId,
		new Set(households.map(({ householdId }) => householdId)),
		[recipes, exportedVersions, meals, storedPreferences, storedGroceries]
	);
	// Decoding fills in what older rows lack, so it goes before the manifest measures the file.
	const taxonomy = await decodeFile(
		PortableTaxonomyFileSchema,
		{
			version: PORTABLE_FILE_VERSION,
			globalSeedVersion: GLOBAL_TAXONOMY_SEED_VERSION,
			...catalogRows
		},
		'validate taxonomy export'
	);
	// A line can use a food that another household keeps to itself. The archive has only its words.
	const portableRecipes = await mapInParts(recipes, (recipe) =>
		withoutConflictClocks(unlinkUnknownRows(recipe, isKnown))
	);
	const activeRecipes = portableRecipes.filter(({ deletedAt }) => deletedAt === null);
	const deletedRecipes = portableRecipes.filter(({ deletedAt }) => deletedAt !== null);
	const portableVersions = await mapInParts(exportedVersions, (version) => ({
		...withoutConflictClocks(version),
		recipe:
			version.recipe === null
				? null
				: withoutConflictClocks(unlinkUnknownRows(version.recipe, isKnown))
	}));
	// Meal provenance stays as the household has it, even when the recipe belongs to another member.
	const portableMeals = await mapInParts(meals, (meal) =>
		withoutConflictClocks(unlinkUnknownRows(meal, isKnown))
	);
	const portableCheckIns = checkIns.map(withoutConflictClocks);
	const preferences = {
		version: PORTABLE_FILE_VERSION,
		userFoodPreferences: storedPreferences.userFoodPreferences.filter(
			({ foodId, foodName }) => isKnown(foodId) || typeof foodName === 'string'
		),
		userFoodDisplayPreferences: storedPreferences.userFoodDisplayPreferences.flatMap(
			(row) => knownFoodDisplay(row, isKnown) ?? []
		),
		householdFoodDisplayPreferences: storedPreferences.householdFoodDisplayPreferences.flatMap(
			(row) => knownFoodDisplay(row, isKnown) ?? []
		),
		userUnitDisplayPreferences: storedPreferences.userUnitDisplayPreferences.flatMap(
			(row) => knownUnitDisplay(row, isKnown) ?? []
		),
		householdUnitDisplayPreferences: storedPreferences.householdUnitDisplayPreferences.flatMap(
			(row) => knownUnitDisplay(row, isKnown) ?? []
		)
	};
	const groceries = {
		version: PORTABLE_FILE_VERSION,
		marks: storedGroceries.marks.flatMap((row) => knownGroceries(row, isKnown) ?? []),
		items: storedGroceries.items.flatMap((row) => knownGroceries(row, isKnown) ?? []),
		pantry: storedGroceries.pantry.flatMap((row) => knownGroceries(row, isKnown) ?? [])
	};

	const referencedUserIds = new Set<string>([
		exporterId,
		...households.flatMap(({ createdByUserId }) => (createdByUserId ? [createdByUserId] : [])),
		...recipes.map(({ ownerUserId }) => ownerUserId),
		...meals.flatMap(({ plannedCookUserId }) => (plannedCookUserId ? [plannedCookUserId] : [])),
		...checkIns.map(({ reporterUserId }) => reporterUserId)
	]);
	const attributionByUser = new Map<string, PortableUserAttribution>(
		[...source.userAttributions, exporter, ...localUsers].map((attribution) => [
			attribution.workosUserId,
			attribution
		])
	);
	const users = [...referencedUserIds].toSorted().map(
		(workosUserId) =>
			attributionByUser.get(workosUserId) ?? {
				workosUserId,
				displayName: workosUserId,
				profilePictureUrl: null
			}
	);

	const content = {
		users: { version: PORTABLE_FILE_VERSION, users },
		households: { version: PORTABLE_FILE_VERSION, households, appliances },
		recipes: { version: PORTABLE_FILE_VERSION, recipes: activeRecipes },
		meals: { version: PORTABLE_FILE_VERSION, meals: portableMeals },
		checkIns: { version: PORTABLE_FILE_VERSION, checkIns: portableCheckIns },
		taxonomy,
		preferences,
		...(deletedRecipes.length > 0
			? { deletedRecipes: { version: PORTABLE_FILE_VERSION, recipes: deletedRecipes } }
			: {}),
		...(portableVersions.length > 0
			? { recipeVersions: { version: PORTABLE_FILE_VERSION, versions: portableVersions } }
			: {}),
		...(fileCount(groceries) > 0 ? { groceries } : {}),
		...(memberships.some(({ status }) => status === 'detached')
			? {
					detachedHouseholds: {
						version: PORTABLE_FILE_VERSION,
						households: memberships
							.filter(({ status }) => status === 'detached')
							.map(({ householdId, detachedAt, denialCode }) => ({
								householdId,
								detachedAt,
								denialCode
							}))
					}
				}
			: {})
	};

	const entryValues: [string, unknown][] = [
		['users.json', content.users],
		['households.json', content.households],
		['recipes.json', content.recipes],
		['meals.json', content.meals],
		['check-ins.json', content.checkIns],
		['taxonomy.json', content.taxonomy],
		['preferences.json', content.preferences],
		...(content.deletedRecipes
			? ([['deleted-recipes.json', content.deletedRecipes]] as [string, unknown][])
			: []),
		...(content.recipeVersions
			? ([['recipe-versions.json', content.recipeVersions]] as [string, unknown][])
			: []),
		...(content.groceries ? ([['groceries.json', content.groceries]] as [string, unknown][]) : []),
		...(content.detachedHouseholds
			? ([['detached-households.json', content.detachedHouseholds]] as [string, unknown][])
			: [])
	];
	const files = await mapInParts(entryValues, ([name, value]) => ({
		name,
		bytes: textEncoder.encode(jsonText(value)).byteLength,
		count: fileCount(value)
	}));
	const { pictures, leftOut } = exportedPictures(
		source,
		[
			...recipes,
			...portableVersions.flatMap(({ recipe }) => recipe ?? []),
			...meals.flatMap((meal) => (isRecipeFollowingMeal(meal) ? [] : meal))
		],
		files.reduce((total, { bytes }) => total + bytes, 0)
	);
	if (leftOut > 0) options.onPicturesLeftOut?.(leftOut);
	const manifest = {
		archiveFormatVersion: PORTABLE_ARCHIVE_FORMAT_VERSION,
		domainContractVersion: 1,
		createdAt: options.createdAt ?? (new Date().toISOString() as `${string}Z`),
		exporterWorkosUserId: exporterId,
		appVersion: options.appVersion ?? '0.0.1',
		globalTaxonomySeedVersion: GLOBAL_TAXONOMY_SEED_VERSION,
		files: [
			...files,
			...[...pictures].map(([id, blob]) => ({
				name: pictureEntryName(id, blob),
				bytes: blob.size,
				count: 1
			}))
		]
	};

	return {
		manifest: decode(PortableManifestSchema, manifest, 'validate manifest export'),
		users: decode(PortableUsersFileSchema, content.users, 'validate users export'),
		households: decode(
			PortableHouseholdsFileSchema,
			content.households,
			'validate households export'
		),
		recipes: await decodeFile(
			PortableRecipesFileSchema,
			content.recipes,
			'validate recipes export'
		),
		meals: await decodeFile(PortableMealsFileSchema, content.meals, 'validate meals export'),
		checkIns: await decodeFile(
			PortableCheckInsFileSchema,
			content.checkIns,
			'validate check-ins export'
		),
		taxonomy: content.taxonomy,
		preferences: decode(
			PortablePreferencesFileSchema,
			content.preferences,
			'validate preferences export'
		),
		...(content.deletedRecipes
			? {
					deletedRecipes: await decodeFile(
						PortableDeletedRecipesFileSchema,
						content.deletedRecipes,
						'validate deleted recipes export'
					)
				}
			: {}),
		...(content.detachedHouseholds
			? {
					detachedHouseholds: decode(
						PortableDetachedHouseholdsFileSchema,
						content.detachedHouseholds,
						'validate detached households export'
					)
				}
			: {}),
		...(content.recipeVersions
			? {
					recipeVersions: await decodeFile(
						PortableRecipeVersionsFileSchema,
						content.recipeVersions,
						'validate recipe versions export'
					)
				}
			: {}),
		...(content.groceries
			? {
					groceries: await decodeFile(
						PortableGroceriesFileSchema,
						content.groceries,
						'validate groceries export'
					)
				}
			: {}),
		...(pictures.size > 0 ? { pictures } : {})
	};
};

const profileAttribution = ({
	workosUserId,
	displayName,
	profilePictureUrl
}: PortableUserAttribution): PortableUserAttribution => ({
	workosUserId,
	displayName,
	profilePictureUrl
});

/**
 * Decodes the recipes, versions, meals, and check-ins of `source`, without the damaged ones, so those
 * cannot stop an export. A recipe-following meal that would go out as a copy goes too when a damaged
 * version or check-in may decide its version: the copy would keep the wrong recipe for good. `leftOut`
 * counts the records `exporterId` could have exported, including the check-ins of the meals left out.
 * A record too damaged to say whose it is counts as theirs.
 */
const withoutDamagedContent = async (
	source: StoredSource,
	exporterId: string
): Promise<{ source: PortableSource; leftOut: number }> => {
	const recipes = await decodeRowsInParts(StoredRecipeSchema, source.recipes);
	const recipeVersions = await decodeRowsInParts(RecipeVersionSchema, source.recipeVersions);
	const meals = await decodeRowsInParts(StoredMealSchema, source.meals);
	const mealCheckIns = await decodeRowsInParts(MealCheckInSchema, source.mealCheckIns);
	const groceryMarks = await decodeRowsInParts(GroceryMarkSchema, source.groceryMarks);
	const groceryItems = await decodeRowsInParts(GroceryItemSchema, source.groceryItems);
	const pantryItems = await decodeRowsInParts(PantryItemSchema, source.pantryItems);

	const memberships = exporterMemberships(source, exporterId);
	const householdIds = new Set(memberships.map(({ householdId }) => householdId));
	const activeIn = new Set(
		memberships.filter(({ status }) => status === 'active').map(({ householdId }) => householdId)
	);
	const isExporters = (userId: unknown) => typeof userId !== 'string' || userId === exporterId;
	const isVisibleMeal = (meal: StoreRow<'meals'>) =>
		!isDeletedRow(meal) &&
		(typeof meal.householdId !== 'string' || householdIds.has(meal.householdId));
	const visibleMeals = source.meals.filter(isVisibleMeal);
	const visibleMealIds = new Set(visibleMeals.map(({ id }) => id));
	const followedRecipeIds = new Set(
		visibleMeals
			.filter(({ followsRecipe }) => followsRecipe === true)
			.map(({ sourceRecipeId }) => sourceRecipeId)
	);
	const ownRecipeIds = new Set(
		recipes.decoded
			.filter((recipe) => isRecipeAggregate(recipe) && recipe.ownerUserId === exporterId)
			.map(({ id }) => id)
	);
	const damagedVersionRecipes = new Set(recipeVersions.damaged.map(({ recipeId }) => recipeId));
	const damagedCheckInMeals = new Set(mealCheckIns.damaged.map(({ mealId }) => mealId));
	const uncertainCopyIds = new Set(
		meals.decoded
			.filter(isLiveMeal)
			.filter(isRecipeFollowingMeal)
			.filter(
				({ id, householdId, sourceRecipeId }) =>
					!(ownRecipeIds.has(sourceRecipeId) && activeIn.has(householdId)) &&
					(damagedVersionRecipes.has(sourceRecipeId) || damagedCheckInMeals.has(id))
			)
			.map(({ id }) => id)
	);
	const omittedMeals = [
		...meals.damaged,
		...source.meals.filter(({ id }) => uncertainCopyIds.has(id))
	];
	const leftOutMeals = omittedMeals.filter(isVisibleMeal);
	const leftOutMealIds = new Set(leftOutMeals.map(({ id }) => id));

	const leftOut =
		recipes.damaged.filter(({ ownerUserId }) => isExporters(ownerUserId)).length +
		recipeVersions.damaged.filter(
			({ ownerUserId, recipeId }) => isExporters(ownerUserId) || followedRecipeIds.has(recipeId)
		).length +
		leftOutMeals.length +
		mealCheckIns.damaged.filter(
			({ reporterUserId, mealId }) =>
				isExporters(reporterUserId) || visibleMealIds.has(mealId ?? '')
		).length +
		mealCheckIns.decoded.filter(({ mealId }) => mealId !== null && leftOutMealIds.has(mealId))
			.length +
		[...groceryMarks.damaged, ...groceryItems.damaged, ...pantryItems.damaged].filter(
			(row) =>
				!isDeletedRow(row) &&
				(typeof row.householdId !== 'string' || householdIds.has(row.householdId))
		).length;

	return {
		source: {
			...source,
			recipes: recipes.decoded,
			recipeVersions: recipeVersions.decoded,
			meals: meals.decoded.filter(({ id }) => !uncertainCopyIds.has(id)),
			mealCheckIns: mealCheckIns.decoded,
			groceryMarks: groceryMarks.decoded,
			groceryItems: groceryItems.decoded,
			pantryItems: pantryItems.decoded
		},
		leftOut
	};
};

export const collectPortableArchive = async (
	database: MaalDatabase,
	profileId: string,
	options: PortableExportOptions = {}
): Promise<PortableArchive> => {
	const [profile, profiles, rows] = await Promise.all([
		database.profiles.get(profileId),
		database.profiles.toArray(),
		Promise.all(
			PORTABLE_SOURCE_STORES.map(async (store) => [store, await database.table(store).toArray()])
		)
	]);
	if (!profile) {
		throw archiveError(
			'invalid_content',
			'select export profile',
			'The export profile is missing.'
		);
	}
	// Each entry holds its own table's rows, which is exactly the StoredSource shape.
	const { source, leftOut } = await withoutDamagedContent(
		Object.fromEntries(rows) as StoredSource,
		profile.workosUserId
	);
	if (leftOut > 0) options.onLeftOut?.(leftOut);
	return buildPortableArchive(
		source,
		profileAttribution(profile),
		profiles.map(profileAttribution),
		options
	);
};

const archiveEntries = (archive: PortableArchive): [PortableEntryName, unknown][] => [
	['manifest.json', archive.manifest],
	['users.json', archive.users],
	['households.json', archive.households],
	['recipes.json', archive.recipes],
	['meals.json', archive.meals],
	['check-ins.json', archive.checkIns],
	['taxonomy.json', archive.taxonomy],
	['preferences.json', archive.preferences],
	...(archive.deletedRecipes
		? ([['deleted-recipes.json', archive.deletedRecipes]] as [PortableEntryName, unknown][])
		: []),
	...(archive.detachedHouseholds
		? ([['detached-households.json', archive.detachedHouseholds]] as [PortableEntryName, unknown][])
		: []),
	...(archive.recipeVersions
		? ([['recipe-versions.json', archive.recipeVersions]] as [PortableEntryName, unknown][])
		: []),
	...(archive.groceries
		? ([['groceries.json', archive.groceries]] as [PortableEntryName, unknown][])
		: [])
];

export const createPortableArchiveBlob = async (archive: PortableArchive): Promise<Blob> => {
	const writer = new ZipWriter(new BlobWriter('application/zip'));
	for (const [name, value] of archiveEntries(archive)) {
		await writer.add(name, new TextReader(jsonText(value)), { level: 6 });
	}
	for (const [id, blob] of archive.pictures ?? []) {
		await writer.add(pictureEntryName(id, blob), new BlobReader(blob), { level: 0 });
	}
	return writer.close();
};

export const exportPortableArchive = async (
	database: MaalDatabase,
	profileId: string,
	options?: PortableExportOptions
): Promise<Blob> =>
	createPortableArchiveBlob(await collectPortableArchive(database, profileId, options));

const readEntryText = async (entry: Entry): Promise<string> => {
	if (entry.directory || !('getData' in entry))
		throw archiveError('invalid_zip', 'read archive entry', 'A ZIP entry is unreadable.');
	return entry.getData(new TextWriter());
};

/** A picture as this device would store it. Anything else in its place refuses the whole archive. */
const readEntryPicture = async (entry: Entry): Promise<Blob> => {
	if (entry.directory || !('getData' in entry))
		throw archiveError('invalid_zip', 'read archive entry', 'A ZIP entry is unreadable.');
	const bytes = new Uint8Array(await entry.getData(new Uint8ArrayWriter()));
	const type = pictureType(bytes);
	if (type === null) {
		throw archiveError(
			'invalid_content',
			'read archive picture',
			'A picture in the archive is not an image Maal can use.'
		);
	}
	return new Blob([bytes], { type });
};

export const decodePortableArchive = async (blob: Blob): Promise<PortableArchive> => {
	if (blob.size > MAX_COMPRESSED_ARCHIVE_BYTES) {
		throw archiveError(
			'resource_limit',
			'open portable archive',
			'The archive is larger than 256 MiB.'
		);
	}
	const reader = new ZipReader(new BlobReader(blob));
	try {
		const entries = await reader.getEntries();
		const seen = new Set<string>();
		let compressedBytes = 0;
		let uncompressedBytes = 0;
		for (const entry of entries) {
			if (
				entry.directory ||
				entry.filename.includes('/') ||
				entry.filename.includes('\\') ||
				!(knownEntryNames.has(entry.filename) || pictureEntryId(entry.filename))
			) {
				throw archiveError(
					'invalid_zip',
					'inspect portable archive',
					'The archive has an unknown path.'
				);
			}
			if (seen.has(entry.filename)) {
				throw archiveError(
					'invalid_zip',
					'inspect portable archive',
					'The archive repeats a file name.'
				);
			}
			seen.add(entry.filename);
			compressedBytes += entry.compressedSize;
			uncompressedBytes += entry.uncompressedSize;
			if (entry.uncompressedSize > MAX_JSON_ENTRY_BYTES) {
				throw archiveError(
					'resource_limit',
					'inspect portable archive',
					'A JSON file is larger than 128 MiB.'
				);
			}
			if (pictureEntryId(entry.filename) && entry.uncompressedSize > MAX_PICTURE_BYTES) {
				throw archiveError(
					'resource_limit',
					'inspect portable archive',
					'A picture is larger than 3 MiB.'
				);
			}
		}
		if (
			compressedBytes > MAX_COMPRESSED_ARCHIVE_BYTES ||
			uncompressedBytes > MAX_UNCOMPRESSED_ARCHIVE_BYTES
		) {
			throw archiveError(
				'resource_limit',
				'inspect portable archive',
				'The archive exceeds its size limit.'
			);
		}
		for (const name of REQUIRED_PORTABLE_ENTRY_NAMES) {
			if (!seen.has(name)) {
				throw archiveError(
					'invalid_zip',
					'inspect portable archive',
					`The archive is missing ${name}.`
				);
			}
		}

		const values = new Map<string, { parsed: unknown; bytes: number; count: number }>();
		const pictures = new Map<string, Blob>();
		for (const entry of entries) {
			const pictureId = pictureEntryId(entry.filename);
			if (pictureId) {
				const picture = await readEntryPicture(entry);
				pictures.set(pictureId, picture);
				values.set(entry.filename, { parsed: null, bytes: picture.size, count: 1 });
				continue;
			}
			const text = await readEntryText(entry);
			const bytes = textEncoder.encode(text).byteLength;
			if (bytes > MAX_JSON_ENTRY_BYTES) {
				throw archiveError(
					'resource_limit',
					'read portable archive',
					'A JSON file exceeds its limit.'
				);
			}
			const parsed = parseJson(text, entry.filename);
			values.set(entry.filename, { parsed, bytes, count: fileCount(parsed) });
		}

		const value = (name: PortableEntryName): unknown => values.get(name)?.parsed;
		const rawManifest = value('manifest.json');
		const rawArchiveVersion =
			typeof rawManifest === 'object' && rawManifest !== null
				? (rawManifest as Record<string, unknown>).archiveFormatVersion
				: undefined;
		if (
			typeof rawArchiveVersion === 'number' &&
			rawArchiveVersion > PORTABLE_ARCHIVE_FORMAT_VERSION
		) {
			throw archiveError(
				'unsupported_version',
				'decode portable archive',
				'This archive was created by a newer Maal version.'
			);
		}
		const manifest = decode(PortableManifestSchema, rawManifest, 'decode manifest.json');
		const summaryNames = new Set<string>();
		for (const summary of manifest.files) {
			if (summaryNames.has(summary.name)) {
				throw archiveError(
					'invalid_content',
					'verify archive summary',
					'A file summary is repeated.'
				);
			}
			summaryNames.add(summary.name);
			const actual = values.get(summary.name);
			if (!actual || actual.bytes !== summary.bytes || actual.count !== summary.count) {
				throw archiveError(
					'invalid_content',
					'verify archive summary',
					'An archive file summary does not match.'
				);
			}
		}
		for (const name of seen) {
			if (name !== 'manifest.json' && !summaryNames.has(name)) {
				throw archiveError(
					'invalid_content',
					'verify archive summary',
					'An archive file has no summary.'
				);
			}
		}

		return {
			manifest,
			users: decode(PortableUsersFileSchema, value('users.json'), 'decode users.json'),
			households: decode(
				PortableHouseholdsFileSchema,
				value('households.json'),
				'decode households.json'
			),
			recipes: await decodeFile(
				PortableRecipesFileSchema,
				value('recipes.json'),
				'decode recipes.json'
			),
			meals: await decodeFile(PortableMealsFileSchema, value('meals.json'), 'decode meals.json'),
			checkIns: await decodeFile(
				PortableCheckInsFileSchema,
				value('check-ins.json'),
				'decode check-ins.json'
			),
			taxonomy: await decodeFile(
				PortableTaxonomyFileSchema,
				value('taxonomy.json'),
				'decode taxonomy.json'
			),
			preferences: decode(
				PortablePreferencesFileSchema,
				value('preferences.json'),
				'decode preferences.json'
			),
			...(seen.has('deleted-recipes.json')
				? {
						deletedRecipes: await decodeFile(
							PortableDeletedRecipesFileSchema,
							value('deleted-recipes.json'),
							'decode deleted-recipes.json'
						)
					}
				: {}),
			...(seen.has('detached-households.json')
				? {
						detachedHouseholds: decode(
							PortableDetachedHouseholdsFileSchema,
							value('detached-households.json'),
							'decode detached-households.json'
						)
					}
				: {}),
			...(seen.has('recipe-versions.json')
				? {
						recipeVersions: await decodeFile(
							PortableRecipeVersionsFileSchema,
							value('recipe-versions.json'),
							'decode recipe-versions.json'
						)
					}
				: {}),
			...(seen.has('groceries.json')
				? {
						groceries: await decodeFile(
							PortableGroceriesFileSchema,
							value('groceries.json'),
							'decode groceries.json'
						)
					}
				: {}),
			...(pictures.size > 0 ? { pictures } : {})
		};
	} catch (error) {
		if (error instanceof PortableArchiveError) throw error;
		throw archiveError(
			'invalid_zip',
			'open portable archive',
			'The ZIP file is corrupt or truncated.'
		);
	} finally {
		await reader.close();
	}
};
