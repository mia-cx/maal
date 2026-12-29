import { Schema } from 'effect';
import { uuidv7 } from 'uuidv7';

import {
	catalogIdsInUse,
	knownFoodDisplay,
	knownGroceries,
	knownUnitDisplay,
	unlinkUnknownRows
} from '$lib/client/local/catalog-usage.js';
import { runTrackedLocalCommit } from '$lib/client/local/commit-activity.js';
import {
	catalogReady,
	type LocalStoreName,
	type MaalDatabase
} from '$lib/client/local/database.js';
import { decodeRows } from '$lib/client/local/decode-rows.js';
import { pauseInParts } from '$lib/client/local/in-parts.js';
import { activeHouseholdKey } from '$lib/client/local/profiles.js';
import type { PictureRecord } from '$lib/client/local/records.js';
import { picturesInUse } from '$lib/client/pictures/store.js';
import { readStoredRecipeVersions } from '$lib/client/recipes/versions.js';
import { requestLocalSync, type SyncRequestedScope } from '$lib/client/sync/requests.js';
import { derivedId } from '$lib/domain/contracts/derived-id.js';
import { PortableArchiveError } from '$lib/domain/contracts/errors.js';
import {
	GROCERY_STORES,
	type GroceryItem,
	type GroceryStore
} from '$lib/domain/groceries/schema.js';
import {
	hasCachedPermission,
	householdWritePermission
} from '$lib/domain/household/permissions.js';
import { sameRecipeContent } from '$lib/domain/meals/recipe-following.js';
import {
	isPictureOf,
	newPictureId,
	pictureAddress,
	uploadedPictureId
} from '$lib/domain/pictures.js';
import type { PortableArchive } from '$lib/domain/portability/schema.js';
import {
	catalogOwner,
	isShippedId,
	type CatalogRow,
	type UserFoodDisplayPreference,
	type UserFoodPreference,
	type UserUnitDisplayPreference
} from '$lib/domain/taxonomy/schema.js';
import type { StoredMeal } from '$lib/domain/meals/schema.js';
import { RecipeAggregateSchema, type StoredRecipe } from '$lib/domain/recipes/schema.js';
import {
	RecipeVersionSchema,
	newestContentVersion,
	recipeVersion,
	type RecipeVersion
} from '$lib/domain/recipes/versions.js';
import {
	HOUSEHOLD_SYNC_ENTITY_DESCRIPTORS,
	type HouseholdSyncEntityDescriptor
} from '$lib/sync/household-entities.js';
import * as m from '$lib/paraglide/messages.js';
import type { HouseholdSyncEntityKind } from '$lib/sync/household-contracts.js';
import { localeRank } from '$lib/taxonomy/aliases.js';
import {
	USER_SYNC_ENTITY_DESCRIPTORS,
	type UserSyncEntityDescriptor
} from '$lib/sync/user-entities.js';
import type { UserSyncEntityKind } from '$lib/sync/contracts.js';

import {
	CATALOG_STORES,
	catalogReuse,
	contentOf,
	readLocalCatalog,
	type CatalogStore,
	type LocalCatalog
} from './catalog-reuse.js';

export type ImportResolution = 'keep-local' | 'replace' | 'import-as-copy';

export interface PortableImportCollision {
	readonly collisionId: string;
	readonly store: PortableImportStore;
	readonly importedId: string;
	readonly localId: string;
	/** Display name of the archived record: a title, name, label, or the food or unit it is about. */
	readonly label: string;
	readonly kind: 'primary-id' | 'natural-key';
	readonly allowedResolutions: readonly ImportResolution[];
}

export type PortableImportStore = Exclude<
	LocalStoreName,
	| 'meta'
	| 'profiles'
	| 'authSlots'
	| 'householdInvites'
	| 'billingCapabilities'
	| 'mcpKeySummaries'
	| 'outbox'
	| 'syncScopes'
	| 'backfillCheckpoints'
	| 'uiState'
	| 'reinstatements'
	| 'foodNames'
	| 'unitNames'
>;

type LocalRows = ReadonlyMap<PortableImportStore, ReadonlyMap<string, Record<string, unknown>>>;

export interface PortableImportPlan {
	readonly profileId: string;
	readonly importerWorkosUserId: string;
	readonly archiveCreatedAt: string;
	readonly collisions: readonly PortableImportCollision[];
	readonly unresolvedCollisionIds: readonly string[];
	readonly warnings: readonly string[];
	readonly writes: ReadonlyMap<PortableImportStore, readonly Record<string, unknown>[]>;
	/** IDs of written rows that overwrite a local row because the user chose `replace`. */
	readonly replacements: ReadonlyMap<PortableImportStore, ReadonlySet<string>>;
	/** The local rows the plan was made from, by ID. A written row that is not among them is new here. */
	readonly seen: LocalRows;
	readonly summary: Readonly<Record<string, number>>;
}

/**
 * Applies one choice to every collision that allows it. Collisions that cannot take the choice,
 * such as a same-name match offered `import-as-copy`, keep no resolution and stay unresolved.
 */
export const bulkResolutions = (
	collisions: readonly PortableImportCollision[],
	resolution: ImportResolution
): Record<string, ImportResolution> =>
	Object.fromEntries(
		collisions
			.filter(({ allowedResolutions }) => allowedResolutions.includes(resolution))
			.map(({ collisionId }) => [collisionId, resolution])
	);

const archiveError = (
	code: PortableArchiveError['code'],
	operation: string,
	message: string
): PortableArchiveError => new PortableArchiveError({ code, operation, message });

const asRecord = (value: object): Record<string, unknown> => value as Record<string, unknown>;
const copyRecord = (value: object): Record<string, unknown> => structuredClone(asRecord(value));
const text = (value: unknown): string => (typeof value === 'string' ? value : '');
const rowId = (store: PortableImportStore, row: Record<string, unknown>): string =>
	store === 'households'
		? text(row.householdId)
		: store === 'userAttributions'
			? text(row.workosUserId)
			: store === 'memberships'
				? text(row.membershipId)
				: text(row.id);

/** Bookkeeping, and what follows from other fields. */
const NOT_COMPARED = new Set([
	'conflictClocks',
	'revision',
	'schemaVersion',
	'searchTokens',
	'foodName',
	'foodHouseholdId'
]);

/** Any fixed order puts two records side by side, and `localeCompare` is slow. */
const compareText = (left: string, right: string): number =>
	left === right ? 0 : left < right ? -1 : 1;

const portableValue = (value: unknown): unknown => {
	if (Array.isArray(value)) {
		const items = value.map(portableValue);
		if (items.every((item) => typeof item === 'string')) return items.toSorted();
		if (
			items.every(
				(item) =>
					typeof item === 'object' &&
					item !== null &&
					typeof (item as Record<string, unknown>).id === 'string'
			)
		) {
			return items.toSorted((left, right) =>
				compareText(
					text((left as Record<string, unknown>).id),
					text((right as Record<string, unknown>).id)
				)
			);
		}
		return items;
	}
	if (typeof value !== 'object' || value === null) return value;
	return Object.fromEntries(
		Object.entries(value)
			.filter(([key]) => !NOT_COMPARED.has(key))
			.toSorted(([left], [right]) => compareText(left, right))
			.map(([key, field]) => [key, portableValue(field)])
	);
};

export const portableRecordsEqual = (left: unknown, right: unknown): boolean =>
	JSON.stringify(portableValue(left)) === JSON.stringify(portableValue(right));

const mapId = (mapping: ReadonlyMap<string, string>, value: unknown): unknown =>
	typeof value === 'string' ? (mapping.get(value) ?? value) : value;

const remapChildCollection = (
	row: Record<string, unknown>,
	field: string,
	copyRoot: boolean,
	referenceField?: string
): void => {
	const children = row[field];
	if (!Array.isArray(children)) return;
	const childIds = new Map<string, string>();
	if (copyRoot) {
		for (const child of children) {
			if (typeof child !== 'object' || child === null) continue;
			const id = text((child as Record<string, unknown>).id);
			if (id) childIds.set(id, uuidv7());
		}
	}
	row[field] = children.map((child) => {
		if (typeof child !== 'object' || child === null) return child;
		const next = { ...(child as Record<string, unknown>) };
		if (copyRoot && typeof next.id === 'string') next.id = childIds.get(next.id) ?? uuidv7();
		if (referenceField && typeof next[referenceField] === 'string') {
			next[referenceField] = childIds.get(text(next[referenceField])) ?? next[referenceField];
		}
		return next;
	});
};

/**
 * A user recipe is not part of any household copy, so its `savedFromHouseholdId` keeps the original
 * household when the importer knows it and is cleared otherwise. It never points at a local-only
 * copy, because the recipe syncs in the user scope and the server has never seen that household.
 */
const remapRecipe = (
	input: object,
	id: string,
	ownerUserId: string,
	knownHouseholdIds: ReadonlySet<string>,
	taxonomyIds: ReadonlyMap<string, string>,
	copyRoot: boolean
): Record<string, unknown> => {
	const row = copyRecord(input);
	row.id = id;
	row.ownerUserId = ownerUserId;
	if (!knownHouseholdIds.has(text(row.savedFromHouseholdId))) row.savedFromHouseholdId = null;
	for (const field of [
		'ingredients',
		'instructions',
		'applianceRequirements',
		'classifications',
		'media',
		'nutritionFacts'
	]) {
		remapChildCollection(row, field, copyRoot);
	}
	const instructionIds = new Map<string, string>();
	if (copyRoot && Array.isArray(row.instructions)) {
		const original = (asRecord(input).instructions as object[]) ?? [];
		for (let index = 0; index < original.length; index += 1) {
			instructionIds.set(
				text(asRecord(original[index]).id),
				text(asRecord((row.instructions as object[])[index]).id)
			);
		}
	}
	if (Array.isArray(row.instructionEvents)) {
		row.instructionEvents = row.instructionEvents.map((event) => {
			const next = copyRecord(event as object);
			if (copyRoot) next.id = uuidv7();
			next.recipeInstructionId = mapId(instructionIds, next.recipeInstructionId);
			next.unitId = mapId(taxonomyIds, next.unitId);
			next.baseUnitId = mapId(taxonomyIds, next.baseUnitId);
			return next;
		});
	}
	if (Array.isArray(row.ingredients)) {
		row.ingredients = row.ingredients.map((ingredient) => ({
			...asRecord(ingredient as object),
			foodId: mapId(taxonomyIds, asRecord(ingredient as object).foodId),
			unitId: mapId(taxonomyIds, asRecord(ingredient as object).unitId),
			baseUnitId: mapId(taxonomyIds, asRecord(ingredient as object).baseUnitId)
		}));
	}
	if (Array.isArray(row.nutritionFacts)) {
		row.nutritionFacts = row.nutritionFacts.map((fact) => ({
			...asRecord(fact as object),
			unitId: mapId(taxonomyIds, asRecord(fact as object).unitId),
			baseUnitId: mapId(taxonomyIds, asRecord(fact as object).baseUnitId)
		}));
	}
	return row;
};

const remapMeal = (
	input: object,
	id: string,
	householdId: string,
	recipeIds: ReadonlyMap<string, string>,
	taxonomyIds: ReadonlyMap<string, string>,
	copyRoot: boolean
): Record<string, unknown> => {
	const row = copyRecord(input);
	row.id = id;
	row.householdId = householdId;
	row.sourceRecipeId = mapId(recipeIds, row.sourceRecipeId);
	for (const field of [
		'ingredients',
		'instructions',
		'applianceRequirements',
		'classifications',
		'media',
		'nutritionFacts'
	]) {
		remapChildCollection(row, field, copyRoot);
	}
	const instructionIds = new Map<string, string>();
	if (copyRoot && Array.isArray(row.instructions)) {
		const original = (asRecord(input).instructions as object[]) ?? [];
		for (let index = 0; index < original.length; index += 1) {
			instructionIds.set(
				text(asRecord(original[index]).id),
				text(asRecord((row.instructions as object[])[index]).id)
			);
		}
	}
	if (Array.isArray(row.instructionEvents)) {
		row.instructionEvents = row.instructionEvents.map((event) => {
			const next = copyRecord(event as object);
			if (copyRoot) next.id = uuidv7();
			next.mealInstructionId = mapId(instructionIds, next.mealInstructionId);
			next.unitId = mapId(taxonomyIds, next.unitId);
			next.baseUnitId = mapId(taxonomyIds, next.baseUnitId);
			return next;
		});
	}
	if (Array.isArray(row.ingredients)) {
		row.ingredients = row.ingredients.map((ingredient) => ({
			...asRecord(ingredient as object),
			foodId: mapId(taxonomyIds, asRecord(ingredient as object).foodId),
			unitId: mapId(taxonomyIds, asRecord(ingredient as object).unitId),
			baseUnitId: mapId(taxonomyIds, asRecord(ingredient as object).baseUnitId)
		}));
	}
	if (Array.isArray(row.nutritionFacts)) {
		row.nutritionFacts = row.nutritionFacts.map((fact) => ({
			...asRecord(fact as object),
			unitId: mapId(taxonomyIds, asRecord(fact as object).unitId),
			baseUnitId: mapId(taxonomyIds, asRecord(fact as object).baseUnitId)
		}));
	}
	return row;
};

const UNIQUE_KEYS = new Map<string, readonly string[]>(
	(
		[
			...Object.values(USER_SYNC_ENTITY_DESCRIPTORS),
			...Object.values(HOUSEHOLD_SYNC_ENTITY_DESCRIPTORS)
		] as readonly (UserSyncEntityDescriptor | HouseholdSyncEntityDescriptor)[]
	).flatMap(({ store, uniqueKey }) => (uniqueKey ? [[store, uniqueKey] as const] : []))
);

const naturalKey = (store: PortableImportStore, row: Record<string, unknown>): string | null => {
	const fields = UNIQUE_KEYS.get(store);
	if (!fields || fields.some((field) => row[field] === null)) return null;
	return fields.map((field) => text(row[field])).join('\u0000');
};

/** The local rows that hold the natural key of one of `rows`. */
const rowsWithNaturalKeys = async (
	database: MaalDatabase,
	store: PortableImportStore,
	rows: readonly Record<string, unknown>[]
): Promise<Record<string, unknown>[]> => {
	const fields = UNIQUE_KEYS.get(store);
	const keyed = rows.filter((row) => naturalKey(store, row) !== null);
	if (!fields || keyed.length === 0) return [];
	// The database has a unique index on exactly these fields.
	return database
		.table(store)
		.where(`[${fields.join('+')}]`)
		.anyOf(keyed.map((row) => fields.map((field) => text(row[field]))))
		.toArray();
};

const remapTaxonomyRow = (
	input: object,
	store: PortableImportStore,
	importerWorkosUserId: string,
	exporterWorkosUserId: string,
	householdIds: ReadonlyMap<string, string>,
	taxonomyIds: ReadonlyMap<string, string>,
	newId: string
): Record<string, unknown> => {
	const row = copyRecord(input);
	row.id = newId;
	if (row.workosUserId === exporterWorkosUserId) row.workosUserId = importerWorkosUserId;
	row.householdId = mapId(householdIds, row.householdId);
	row.foodHouseholdId = mapId(householdIds, row.foodHouseholdId);
	for (const field of [
		'foodId',
		'unitId',
		'baseUnitId',
		'defaultMeasureUnitId',
		'defaultMeasureBaseUnitId',
		'preferredMeasureUnitId',
		'preferredMeasureBaseUnitId',
		'preferredFoodAliasId',
		'preferredUnitAliasId',
		'preferredUnitId'
	]) {
		row[field] = mapId(taxonomyIds, row[field]);
	}
	return row;
};

interface PlannerState {
	readonly writes: Map<PortableImportStore, Record<string, unknown>[]>;
	readonly replacements: Map<PortableImportStore, Set<string>>;
	readonly collisions: PortableImportCollision[];
	readonly unresolved: string[];
	/** Records that are here already as they would be written. They still use the planned catalog. */
	readonly matched: Record<string, unknown>[];
	readonly resolutions: Readonly<Record<string, ImportResolution>>;
	/** The local records with an ID from the archive, and every other one a decision was based on. */
	readonly local: Map<PortableImportStore, Map<string, Record<string, unknown>>>;
	/** Display names by archive ID, for labelling records that only reference a food, unit, or meal. */
	readonly names: () => ReadonlyMap<string, string>;
	readonly pause: ReturnType<typeof pauseInParts>;
}

const archivedGroceries = ({
	groceries
}: PortableArchive): Readonly<Record<GroceryStore, readonly object[]>> => ({
	groceryMarks: groceries?.marks ?? [],
	groceryItems: groceries?.items ?? [],
	pantryItems: groceries?.pantry ?? []
});

/** Reads them together: one by one takes seconds for years of meals. */
const readLocalMatches = async (
	database: MaalDatabase,
	archive: PortableArchive
): Promise<PlannerState['local']> => {
	const { householdFoodDisplayPreferences, householdUnitDisplayPreferences } = archive.preferences;
	const archived: Partial<Record<PortableImportStore, readonly object[]>> = {
		households: archive.households.households,
		householdAppliances: archive.households.appliances,
		recipes: [...archive.recipes.recipes, ...(archive.deletedRecipes?.recipes ?? [])],
		recipeVersions: archive.recipeVersions?.versions ?? [],
		meals: archive.meals.meals,
		mealCheckIns: archive.checkIns.checkIns,
		...archivedGroceries(archive),
		userFoodPreferences: archive.preferences.userFoodPreferences,
		userFoodDisplayPreferences: archive.preferences.userFoodDisplayPreferences,
		householdFoodDisplayPreferences,
		userUnitDisplayPreferences: archive.preferences.userUnitDisplayPreferences,
		householdUnitDisplayPreferences
	};
	const stores = Object.entries(archived) as [PortableImportStore, readonly object[]][];
	return new Map(
		await Promise.all(
			stores.map(async ([store, records]) => {
				const ids = records.map((record) => rowId(store, asRecord(record)));
				const rows = (await database.table(store).bulkGet(ids)) as (object | undefined)[];
				return [
					store,
					new Map(rows.flatMap((row, index) => (row ? [[ids[index]!, asRecord(row)]] : [])))
				] as const;
			})
		)
	);
};

/**
 * An archive names only foods and units in review, so the ones that ship are named from here. A name
 * in review here may be private to someone else on this device, so it never labels anything.
 */
const recordNames = (catalog: LocalCatalog, archive: PortableArchive): Map<string, string> => {
	const names = new Map<string, string>();
	const { taxonomy } = archive;
	// Shipped foods have a name in every language, so use the one the household speaks.
	const ranks = localeRank(archive.households.households[0]?.locale ?? 'en-US');
	const rankOf = ({ locale }: { locale: string }) => ranks.get(locale) ?? ranks.size;
	const shipped = [...catalog.foodAliases, ...catalog.unitAliases]
		.filter(({ status, deletedAt }) => status === 'in_production' && deletedAt === null)
		.toSorted(
			(left, right) =>
				rankOf(left) - rankOf(right) ||
				Number(right.defaultForLocale) - Number(left.defaultForLocale)
		);
	for (const alias of [...shipped, ...taxonomy.foodAliases, ...taxonomy.unitAliases]) {
		const targetId = 'foodId' in alias ? alias.foodId : alias.unitId;
		if (!names.has(targetId)) names.set(targetId, alias.alias);
	}
	const recipeTitles = new Map(
		[...archive.recipes.recipes, ...(archive.deletedRecipes?.recipes ?? [])].map(
			({ id, title }) => [id, title] as const
		)
	);
	for (const meal of archive.meals.meals) {
		// A recipe-following meal is named after the recipe it shows.
		const title = 'title' in meal ? meal.title : recipeTitles.get(meal.sourceRecipeId);
		if (title !== undefined) names.set(meal.id, title);
	}
	return names;
};

const recordLabel = (
	store: PortableImportStore,
	row: Record<string, unknown>,
	names: PlannerState['names']
): string => {
	const own = row.title ?? row.name ?? row.alias ?? row.appliance ?? row.label;
	if (typeof own === 'string') {
		return store === 'meals' && typeof row.date === 'string' ? `${own} · ${row.date}` : own;
	}
	return names().get(text(row.foodId ?? row.baseUnitId ?? row.mealId)) ?? text(row.foodName);
};

const addWrite = (
	state: PlannerState,
	store: PortableImportStore,
	row: Record<string, unknown>
): void => {
	const rows = state.writes.get(store) ?? [];
	rows.push(row);
	state.writes.set(store, rows);
};

/** Keeps a local row that decided something, so the import can check that it is still the same. */
const see = (
	state: PlannerState,
	store: PortableImportStore,
	row: Record<string, unknown> | undefined
): void => {
	if (row === undefined) return;
	const rows = state.local.get(store) ?? new Map<string, Record<string, unknown>>();
	rows.set(rowId(store, row), row);
	state.local.set(store, rows);
};

/**
 * Decides whether `row`, an archived record as it would be written here, is written or clashes with a
 * local record. `archivedCatalogRow` makes the same record with the catalog IDs the archive has. A
 * local record that equals either is left alone, whoever submitted the foods and units it uses.
 */
const resolveCandidate = async (
	database: MaalDatabase,
	state: PlannerState,
	store: PortableImportStore,
	row: Record<string, unknown>,
	allowCopy: boolean,
	archivedCatalogRow: () => Record<string, unknown> = () => row
): Promise<{ action: 'write' | 'skip'; id: string; copied: boolean }> => {
	await state.pause();
	const importedId = rowId(store, row);
	const findByNaturalKey = async (
		version: Record<string, unknown>
	): Promise<Record<string, unknown> | undefined> => {
		const [found] = await rowsWithNaturalKeys(database, store, [version]);
		see(state, store, found);
		return found;
	};
	const localById = state.local.get(store)?.get(importedId);
	const local = localById ?? (await findByNaturalKey(row));
	const kind: PortableImportCollision['kind'] = localById ? 'primary-id' : 'natural-key';
	// A same-name match only differs by ID, so compare it as if it already had the local ID.
	const equals = (other: Record<string, unknown>, version: Record<string, unknown>) =>
		portableRecordsEqual(other, { ...version, id: other.id });
	if (!local) {
		if (!UNIQUE_KEYS.has(store)) return { action: 'write', id: importedId, copied: false };
		// A setting for the original food is about another food than the copy, so it never clashes.
		const original = archivedCatalogRow();
		const forOriginal = await findByNaturalKey(original);
		return forOriginal && equals(forOriginal, original)
			? { action: 'skip', id: rowId(store, forOriginal), copied: false }
			: { action: 'write', id: importedId, copied: false };
	}
	const localId = rowId(store, local);
	// Replace writes the archived content under the local ID. D1 allows one row per natural key, so
	// a delete plus an insert under a new ID could reach the server in the wrong order.
	const replace = () => {
		const replaced = state.replacements.get(store) ?? new Set<string>();
		replaced.add(localId);
		state.replacements.set(store, replaced);
		return { action: 'write', id: localId, copied: false } as const;
	};
	if (equals(local, row)) {
		// The same preference, and only the archive knows the name of its food.
		if (typeof row.foodName === 'string' && typeof local.foodName !== 'string') return replace();
		state.matched.push(row);
		return { action: 'skip', id: localId, copied: false };
	}
	const withArchivedCatalog = archivedCatalogRow();
	if (equals(local, withArchivedCatalog)) return { action: 'skip', id: localId, copied: false };

	// Choices are looked up by this ID when the plan is made again, and an archived row can get a
	// different new ID each time. So it names the local record alone.
	const collisionId = `${store}:${kind}:${localId}`;
	const allowedResolutions: readonly ImportResolution[] =
		allowCopy && kind === 'primary-id'
			? ['keep-local', 'replace', 'import-as-copy']
			: ['keep-local', 'replace'];
	state.collisions.push({
		collisionId,
		store,
		importedId,
		localId,
		label: recordLabel(store, withArchivedCatalog, state.names),
		kind,
		allowedResolutions
	});
	const resolution = state.resolutions[collisionId];
	if (!resolution || !allowedResolutions.includes(resolution)) {
		state.unresolved.push(collisionId);
		return { action: 'skip', id: localId, copied: false };
	}
	if (resolution === 'keep-local') return { action: 'skip', id: localId, copied: false };
	if (resolution === 'import-as-copy') return { action: 'write', id: uuidv7(), copied: true };
	return replace();
};

/** What makes two aliases or weights say the same thing. A unit or food only has its ID. */
const catalogKey = (store: CatalogStore, row: Record<string, unknown>): string | null => {
	const name = [
		text(row.locale),
		text(row.sourceDomain ?? ''),
		text(row.alias).trim().toLocaleLowerCase('en-US')
	].join('\u0000');
	if (store === 'unitAliases') return `${text(row.unitId)}\u0000${name}`;
	if (store === 'foodAliases') return `${text(row.foodId)}\u0000${name}`;
	if (store === 'foodWeights') {
		return `${text(row.foodId)}\u0000${text(row.unitId)}\u0000${String(row.grams)}`;
	}
	return null;
};

/**
 * Plans the archived foods, units, aliases, and weights that were in review (spec §9), and maps
 * their archived IDs to the ones on this device. A row that is already here is never overwritten,
 * because the catalog is shared. `catalogReuse` says whether the import may use it; otherwise the
 * archived row comes in under a new ID. Another person's row comes in as the importer's own
 * submission, since only its submitter can sync it. A row that a household keeps to itself stays
 * with that household, as `householdIds` maps it.
 *
 * Returns the IDs of the copies to leave out when no planned record needs them. The device holds
 * their originals, and the archive holds them for its records, or the importer can pick them already.
 */
const planCatalogRows = async (
	database: MaalDatabase,
	catalog: LocalCatalog,
	state: PlannerState,
	archive: PortableArchive,
	importerWorkosUserId: string,
	householdIds: ReadonlyMap<string, string>,
	catalogIds: Map<string, string>
): Promise<ReadonlySet<string>> => {
	const stores = CATALOG_STORES.filter((store) => archive.taxonomy[store].length > 0);
	if (stores.length === 0) return new Set();
	const { mayReuse, canPick } = await catalogReuse(database, catalog, importerWorkosUserId);
	const neededByArchive = catalogIdsInUse(
		[
			archive.recipes,
			archive.deletedRecipes,
			archive.recipeVersions,
			archive.meals,
			archive.preferences,
			archive.groceries
		],
		CATALOG_STORES.flatMap((store) => archive.taxonomy[store] as readonly CatalogRow[])
	);
	const optionalCopies = new Set<string>();
	for (const store of stores) {
		const local = catalog[store].map(asRecord);
		const localById = new Map(local.map((row) => [text(row.id), row]));
		const idByKey = new Map(
			local.flatMap((row) => {
				// A housemate's row that says the same may be private to another household, and the
				// importer's own may use a unit that is.
				const isCandidate =
					row.deletedAt === null &&
					row.correctsId === null &&
					(row.status === 'in_production' ||
						(row.submittedByUserId === importerWorkosUserId && mayReuse(store, text(row.id))));
				const key = isCandidate ? catalogKey(store, row) : null;
				return key === null ? [] : [[key, text(row.id)] as const];
			})
		);
		const archived = (archive.taxonomy[store] as readonly object[])
			.map(asRecord)
			// A base unit goes before the units that convert to it.
			.toSorted(
				(left, right) => Number(right.baseUnitId === right.id) - Number(left.baseUnitId === left.id)
			);
		for (const original of archived) {
			const originalId = text(original.id);
			// A row a household keeps follows that household, which can come in as a new local one.
			const householdId = mapId(householdIds, original.householdId);
			const isKept = typeof original.householdId === 'string';
			const staysPut = householdId === original.householdId;
			// What ships never changes under an import, and is not a row of its own.
			const seeInReview = (row: Record<string, unknown> | undefined) => {
				if (row?.status === 'in_review') see(state, store, row);
			};
			seeInReview(localById.get(originalId));
			if (staysPut && mayReuse(store, originalId)) continue;
			const own = isKept ? staysPut : original.submittedByUserId === importerWorkosUserId;
			const here = localById.get(originalId);
			const row: Record<string, unknown> = {
				...copyRecord(original),
				submittedByUserId: isKept ? null : importerWorkosUserId,
				householdId
			};
			for (const field of [
				'foodId',
				'unitId',
				'baseUnitId',
				'defaultMeasureUnitId',
				'defaultMeasureBaseUnitId',
				'correctsId',
				'mergedIntoId'
			]) {
				if (field in row) row[field] = mapId(catalogIds, row[field]);
			}
			// A copy that says the same about the same rows gets the same ID each time, so importing an
			// archive again finds it here.
			const copyId = derivedId(importerWorkosUserId, originalId, contentOf(row));
			const earlierCopy = localById.get(copyId);
			seeInReview(earlierCopy);
			if (earlierCopy?.deletedAt === null && mayReuse(store, copyId)) {
				catalogIds.set(originalId, copyId);
				continue;
			}
			const id = own && !here ? originalId : earlierCopy ? uuidv7() : copyId;
			catalogIds.set(originalId, id);
			row.id = id;
			// A base unit converts to itself.
			if (row.baseUnitId === originalId) row.baseUnitId = id;
			// A row a household keeps stays its own, so it never stands in for a shared one or the reverse.
			const key = row.correctsId === null && !isKept ? catalogKey(store, row) : null;
			const known = key === null ? undefined : idByKey.get(key);
			if (known !== undefined) {
				seeInReview(localById.get(known));
				catalogIds.set(originalId, known);
				continue;
			}
			if (key !== null) idByKey.set(key, id);
			if (here && !isKept && (neededByArchive.has(originalId) || canPick(here))) {
				optionalCopies.add(id);
			}
			addWrite(state, store, row);
		}
	}
	return optionalCopies;
};

/** Leaves out the catalog copies that no planned record needs, such as after keeping a local one. */
const dropUnusedCopies = (
	local: LocalCatalog,
	state: PlannerState,
	copies: ReadonlySet<string>
): void => {
	if (copies.size === 0) return;
	const isCatalogStore = (store: PortableImportStore) =>
		(CATALOG_STORES as readonly string[]).includes(store);
	const rowsWhere = (isIncluded: (store: PortableImportStore) => boolean) =>
		[...state.writes].flatMap(([store, rows]) => (isIncluded(store) ? rows : []));
	const catalog = rowsWhere(isCatalogStore);
	// A planned record can use a food that is here already, and needs the names planned for it.
	const used = catalogIdsInUse(
		[
			state.matched,
			rowsWhere((store) => !isCatalogStore(store)),
			catalog.filter((row) => !copies.has(text(row.id)))
		],
		[
			...CATALOG_STORES.flatMap((store): readonly CatalogRow[] => local[store]),
			...catalog
		] as CatalogRow[]
	);
	for (const store of CATALOG_STORES) {
		const rows = (state.writes.get(store) ?? []).filter(
			(row) => !copies.has(text(row.id)) || used.has(text(row.id))
		);
		if (rows.length > 0) state.writes.set(store, rows);
		else state.writes.delete(store);
	}
};

const preferenceStores = [
	'userFoodPreferences',
	'userFoodDisplayPreferences',
	'householdFoodDisplayPreferences',
	'userUnitDisplayPreferences',
	'householdUnitDisplayPreferences'
] as const satisfies readonly PortableImportStore[];

const localForkMembership = (
	householdId: string,
	workosUserId: string,
	createdAt: string
): Record<string, unknown> => ({
	membershipId: uuidv7(),
	householdId,
	workosUserId,
	roleSlug: 'admin',
	permissions: ['households:write', 'recipes:read', 'recipes:write', 'meals:read', 'meals:write'],
	status: 'active',
	directoryManaged: false,
	workosCreatedAt: createdAt,
	lastVerifiedAt: createdAt,
	updatedAt: createdAt,
	detachedAt: null,
	denialCode: null,
	source: 'localFork'
});

const validatePlannedUniqueness = (state: PlannerState): void => {
	for (const [store, rows] of state.writes) {
		const ids = new Set<string>();
		const naturalKeys = new Set<string>();
		for (const row of rows) {
			const id = rowId(store, row);
			if (id && ids.has(id)) {
				throw archiveError(
					'invalid_content',
					'validate archive import plan',
					`The archive repeats an identity in ${store}.`
				);
			}
			if (id) ids.add(id);
			const key = naturalKey(store, row);
			if (key && naturalKeys.has(key)) {
				throw archiveError(
					'invalid_content',
					'validate archive import plan',
					`The archive repeats a semantic key in ${store}.`
				);
			}
			if (key) naturalKeys.add(key);
		}
	}
};

const validatePlannedReferences = async (
	database: MaalDatabase,
	catalog: LocalCatalog,
	state: PlannerState
): Promise<void> => {
	const withWrites = (store: PortableImportStore, localIds: readonly unknown[]): Set<string> =>
		new Set([
			...localIds.filter((id) => typeof id === 'string'),
			...(state.writes.get(store) ?? []).map((row) => rowId(store, row))
		]);
	const idsFor = async (store: PortableImportStore): Promise<Set<string>> =>
		withWrites(store, await database.table(store).toCollection().primaryKeys());
	const catalogIdsFor = (store: CatalogStore): Set<string> =>
		withWrites(
			store,
			catalog[store].map(({ id }) => id)
		);
	const foodIds = catalogIdsFor('foods');
	const unitIds = catalogIdsFor('units');
	const foodAliasIds = catalogIdsFor('foodAliases');
	const unitAliasIds = catalogIdsFor('unitAliases');
	const [householdIds, recipeIds, versionIds, mealIds] = await Promise.all([
		idsFor('households'),
		idsFor('recipes'),
		idsFor('recipeVersions'),
		idsFor('meals')
	]);
	// A damaged ID is neither random nor one that ships with the app. It never had a row, so it says
	// nothing about the rest of the archive: the link goes, and a line keeps its own words.
	const catalogIds = [foodIds, unitIds, foodAliasIds, unitAliasIds];
	const isPossible = (id: string) => !isShippedId(id) || catalogIds.some((ids) => ids.has(id));
	const repair = <Row extends object>(
		store: PortableImportStore,
		repaired: (row: Row) => Row | null
	): void => {
		const rows = state.writes.get(store)?.flatMap((row) => repaired(row as Row) ?? []);
		if (rows) state.writes.set(store, rows.map(asRecord));
	};
	repair('recipes', (row: StoredRecipe) => unlinkUnknownRows(row, isPossible));
	repair('meals', (row: StoredMeal) => unlinkUnknownRows(row, isPossible));
	repair('recipeVersions', (row: RecipeVersion) =>
		row.recipe === null ? row : { ...row, recipe: unlinkUnknownRows(row.recipe, isPossible) }
	);
	repair('userFoodPreferences', (row: UserFoodPreference) =>
		isPossible(row.foodId) || typeof row.foodName === 'string' ? row : null
	);
	for (const store of ['userFoodDisplayPreferences', 'householdFoodDisplayPreferences'] as const) {
		repair(store, (row: UserFoodDisplayPreference) => knownFoodDisplay(row, isPossible));
	}
	for (const store of ['userUnitDisplayPreferences', 'householdUnitDisplayPreferences'] as const) {
		repair(store, (row: UserUnitDisplayPreference) => knownUnitDisplay(row, isPossible));
	}
	for (const store of GROCERY_STORES) {
		repair(store, (row: Pick<GroceryItem, 'foodId' | 'unitId' | 'quantity' | 'label'>) =>
			knownGroceries(row, isPossible)
		);
	}
	const requireReference = (
		value: unknown,
		available: ReadonlySet<string>,
		label: string
	): void => {
		if (value === null || value === undefined) return;
		if (typeof value !== 'string' || !available.has(value)) {
			throw archiveError(
				'invalid_content',
				'validate archive references',
				`The archive has an unresolved ${label} reference.`
			);
		}
	};
	for (const row of state.writes.get('householdAppliances') ?? []) {
		requireReference(row.householdId, householdIds, 'household appliance');
	}
	for (const store of CATALOG_STORES) {
		for (const row of state.writes.get(store) ?? []) {
			requireReference(row.householdId, householdIds, 'catalog household');
			requireReference(row.foodId, foodIds, 'catalog food');
			requireReference(row.unitId, unitIds, 'catalog unit');
			requireReference(row.baseUnitId, unitIds, 'catalog base unit');
			requireReference(row.defaultMeasureUnitId, unitIds, 'food unit');
			requireReference(row.defaultMeasureBaseUnitId, unitIds, 'food base unit');
		}
	}
	for (const row of state.writes.get('recipes') ?? []) {
		requireReference(row.savedFromHouseholdId, householdIds, 'saved recipe household');
		for (const ingredient of (row.ingredients as Record<string, unknown>[] | undefined) ?? []) {
			requireReference(ingredient.foodId, foodIds, 'recipe food');
			requireReference(ingredient.unitId, unitIds, 'recipe unit');
			requireReference(ingredient.baseUnitId, unitIds, 'recipe base unit');
		}
	}
	// A meal copy's provenance may name another member's recipe, which syncs only to its owner, so
	// it is not required to resolve on this device. A recipe-following meal shows its recipe, so
	// that recipe must be imported or already here (spec §9).
	for (const row of state.writes.get('meals') ?? []) {
		requireReference(row.householdId, householdIds, 'meal household');
		if (row.followsRecipe === true) {
			requireReference(row.sourceRecipeId, recipeIds, 'followed recipe');
		}
		for (const ingredient of (row.ingredients as Record<string, unknown>[] | undefined) ?? []) {
			requireReference(ingredient.foodId, foodIds, 'meal food');
			requireReference(ingredient.unitId, unitIds, 'meal unit');
			requireReference(ingredient.baseUnitId, unitIds, 'meal base unit');
		}
	}
	for (const row of state.writes.get('mealCheckIns') ?? []) {
		requireReference(row.mealId, mealIds, 'check-in meal');
		requireReference(row.recipeVersionId, versionIds, 'pinned recipe version');
	}
	// A mark outlives its meal, so its meal is not required.
	for (const store of GROCERY_STORES) {
		for (const row of state.writes.get(store) ?? []) {
			requireReference(row.householdId, householdIds, 'grocery household');
			requireReference(row.foodId, foodIds, 'grocery food');
			requireReference(row.unitId, unitIds, 'grocery unit');
		}
	}
	for (const row of state.writes.get('userFoodPreferences') ?? []) {
		// A food whose household is gone is known by the name the preference carries.
		if (typeof row.foodName !== 'string') requireReference(row.foodId, foodIds, 'food preference');
	}
	for (const store of ['userFoodDisplayPreferences', 'householdFoodDisplayPreferences'] as const) {
		for (const row of state.writes.get(store) ?? []) {
			requireReference(row.foodId, foodIds, 'food display preference');
			requireReference(row.preferredFoodAliasId, foodAliasIds, 'food display alias');
			requireReference(row.preferredMeasureUnitId, unitIds, 'food display unit');
			requireReference(row.preferredMeasureBaseUnitId, unitIds, 'food display base unit');
		}
	}
	for (const store of ['userUnitDisplayPreferences', 'householdUnitDisplayPreferences'] as const) {
		for (const row of state.writes.get(store) ?? []) {
			requireReference(row.baseUnitId, unitIds, 'unit display base');
			requireReference(row.preferredUnitId, unitIds, 'unit display preference');
			requireReference(row.preferredUnitAliasId, unitAliasIds, 'unit display alias');
		}
	}
};

/**
 * Plans the archive's recipe versions (spec §9) and returns their IDs on this device, and the
 * archived versions withheld from it. Versions are insert-only: one already here stays as it is. A
 * recipe imported as a copy brings copies of its versions. A recipe kept local brings none, so its
 * meals keep showing the local recipe; a version of it that is not here is withheld. A written
 * recipe whose newest version does not hold its content, such as a replaced one or one from an
 * archive without versions, gets a version: effective now when it has one, else at the recipe's
 * `updatedAt`.
 */
const planRecipeVersions = async (
	database: MaalDatabase,
	state: PlannerState,
	archive: PortableArchive,
	input: {
		readonly recipeIds: ReadonlyMap<string, string>;
		readonly ownerUserId: string;
		readonly remapContent: (
			recipe: object,
			recipeId: string,
			copied: boolean
		) => Record<string, unknown>;
	}
): Promise<{ versionIds: Map<string, string>; withheld: Set<string> }> => {
	const versionIds = new Map<string, string>();
	const withheld = new Set<string>();
	const planned: Record<string, unknown>[] = [];
	const written = new Set((state.writes.get('recipes') ?? []).map(({ id }) => String(id)));
	const kept = new Set(
		state.collisions
			.filter(({ store, localId }) => store === 'recipes' && !written.has(localId))
			.map(({ localId }) => localId)
	);
	const local = state.local.get('recipeVersions');
	for (const archived of archive.recipeVersions?.versions ?? []) {
		await state.pause();
		const recipeId = input.recipeIds.get(archived.recipeId);
		if (recipeId === undefined) continue;
		const copied = recipeId !== archived.recipeId;
		const id = copied ? uuidv7() : archived.id;
		const here = !copied && local?.has(id) === true;
		if (kept.has(recipeId) && !here) {
			withheld.add(archived.id);
			continue;
		}
		versionIds.set(archived.id, id);
		if (here) continue;
		const row = {
			...copyRecord(archived),
			id,
			recipeId,
			ownerUserId: input.ownerUserId,
			recipe:
				archived.recipe === null
					? null
					: { ...input.remapContent(archived.recipe, recipeId, copied), conflictClocks: {} }
		};
		planned.push(row);
		addWrite(state, 'recipeVersions', row);
	}
	const now = new Date().toISOString();
	const plannedByRecipe = Map.groupBy(planned, ({ recipeId }) => recipeId);
	const storedByRecipe = Map.groupBy(
		await readStoredRecipeVersions(database, written),
		({ recipeId }) => recipeId
	);
	for (const recipe of state.writes.get('recipes') ?? []) {
		await state.pause();
		const content = Schema.decodeUnknownSync(RecipeAggregateSchema)({
			...recipe,
			conflictClocks: {}
		});
		const newest = newestContentVersion([
			...(plannedByRecipe.get(content.id) ?? []).map((row) =>
				Schema.decodeUnknownSync(RecipeVersionSchema)({ ...row, conflictClocks: {} })
			),
			...decodeRows(RecipeVersionSchema, storedByRecipe.get(content.id) ?? []).decoded
		]);
		if (newest !== undefined && sameRecipeContent(newest.recipe, content)) continue;
		const effectiveAt = newest === undefined ? content.updatedAt : now;
		addWrite(state, 'recipeVersions', {
			...recipeVersion({
				id: uuidv7(),
				recipeId: content.id,
				ownerUserId: input.ownerUserId,
				effectiveAt,
				recipe: content
			})
		});
	}
	return { versionIds, withheld };
};

/**
 * Brings the archived pictures that the planned records, or records here already, show. Records that
 * become the importer's own take a copy of someone else's picture under an ID of the importer's. Any
 * other picture stays its owner's: it uploads later only as theirs, if they use this device too. From
 * someone else's archive it must also prove whose it is, so a made-up file never stands in for it.
 */
const planPictures = async (
	database: MaalDatabase,
	state: PlannerState,
	archive: PortableArchive,
	input: { readonly importerUserId: string; readonly newHouseholdIds: ReadonlySet<string> }
): Promise<void> => {
	const fromSomeoneElse = archive.manifest.exporterWorkosUserId !== input.importerUserId;
	const recipes = [
		...(state.writes.get('recipes') ?? []),
		...(state.writes.get('recipeVersions') ?? []).flatMap(({ recipe }) =>
			recipe === null ? [] : [asRecord(recipe as object)]
		)
	];
	const meals = state.writes.get('meals') ?? [];
	const becomeOwn = [
		...(fromSomeoneElse ? recipes : []),
		...meals.filter((meal) => input.newHouseholdIds.has(text(meal.householdId)))
	];
	const usersHere = (await database.profiles.toArray()).map(({ workosUserId }) => workosUserId);
	const copies = new Map<string, string>();
	const archivedIds = new Map<string, string>();
	for (const row of becomeOwn) {
		const id = uploadedPictureId(row.imageUrl);
		if (!id) continue;
		const blob = archive.pictures?.get(id);
		if (!blob) {
			// The importer can't fetch someone else's picture, so the record has none. This device can hold
			// pictures the importer may not see, so only one of their own counts here.
			const here = await database.pictures.get(id);
			const isOwn =
				here && (await isPictureOf(id, input.importerUserId, await here.blob.arrayBuffer()));
			if (fromSomeoneElse && !isOwn) row.imageUrl = null;
			continue;
		}
		const bytes = await blob.arrayBuffer();
		if (await isPictureOf(id, input.importerUserId, bytes)) continue;
		const copy = copies.get(id) ?? (await newPictureId(input.importerUserId, bytes));
		copies.set(id, copy);
		archivedIds.set(copy, id);
		row.imageUrl = pictureAddress(copy);
	}
	// A record that is here already can miss its picture, such as after a download that never finished.
	const shown = await picturesInUse(database);
	for (const { imageUrl } of [...recipes, ...meals]) {
		const id = uploadedPictureId(imageUrl);
		if (id) shown.add(id);
	}
	for (const id of shown) {
		const blob = archive.pictures?.get(archivedIds.get(id) ?? id);
		if (!blob || (await database.pictures.get(id))) continue;
		const bytes = await blob.arrayBuffer();
		let owner: string | undefined;
		for (const userId of new Set([...usersHere, archive.manifest.exporterWorkosUserId])) {
			if (await isPictureOf(id, userId, bytes)) owner = userId;
		}
		if (owner === undefined && fromSomeoneElse) continue;
		addWrite(state, 'pictures', {
			id,
			blob,
			createdAt: new Date().toISOString(),
			...(owner !== undefined && usersHere.includes(owner) ? { uploadUserId: owner } : {})
		} satisfies Omit<PictureRecord, 'createdAt'> & { createdAt: string });
	}
};

export const planPortableImport = async (
	database: MaalDatabase,
	archive: PortableArchive,
	profileId: string,
	resolutions: Readonly<Record<string, ImportResolution>> = {}
): Promise<PortableImportPlan> => {
	// An archive refers to shipped foods without holding them, so a new device needs them first.
	await catalogReady(database);
	const profile = await database.profiles.get(profileId);
	if (!profile)
		throw archiveError(
			'invalid_content',
			'plan archive import',
			'The importing profile is missing.'
		);
	const activeMemberships = await database.memberships
		.where('workosUserId')
		.equals(profile.workosUserId)
		.filter(({ status }) => status === 'active')
		.toArray();
	const householdsWhereMay = (entityKind: HouseholdSyncEntityKind) =>
		new Set(
			activeMemberships
				.filter((membership) =>
					hasCachedPermission(membership, householdWritePermission(entityKind))
				)
				.map(({ householdId }) => householdId)
		);
	// An import changes the household like any other edit. Someone who may only read it gets a copy,
	// and someone who only plans its meals leaves its settings as they are.
	const activeHouseholdIds = householdsWhereMay('meal');
	const managedHouseholdIds = householdsWhereMay('household');
	const keepsSettings = (householdId: unknown): boolean =>
		typeof householdId === 'string' &&
		activeHouseholdIds.has(householdId) &&
		!managedHouseholdIds.has(householdId);
	const catalog = await readLocalCatalog(database);
	let names: ReadonlyMap<string, string> | undefined;
	const state: PlannerState = {
		writes: new Map(),
		replacements: new Map(),
		collisions: [],
		unresolved: [],
		matched: [],
		resolutions,
		local: await readLocalMatches(database, archive),
		names: () => (names ??= recordNames(catalog, archive)),
		pause: pauseInParts()
	};
	const warnings: string[] = [];
	const householdIds = new Map<string, string>();
	const taxonomyIds = new Map<string, string>();
	const recipeIds = new Map<string, string>();
	const mealIds = new Map<string, string>();

	for (const archived of archive.households.households) {
		const originalId = archived.householdId;
		if (!activeHouseholdIds.has(originalId)) {
			const id = uuidv7();
			householdIds.set(originalId, id);
			addWrite(state, 'households', {
				...copyRecord(archived),
				householdId: id,
				createdByUserId: profile.workosUserId,
				localOnly: true,
				deletionState: 'active',
				deletedAt: null
			});
			addWrite(
				state,
				'memberships',
				localForkMembership(id, profile.workosUserId, archive.manifest.createdAt)
			);
			warnings.push(m.data_household_becomes_copy({ name: archived.name }));
			continue;
		}
		if (keepsSettings(originalId)) {
			householdIds.set(originalId, originalId);
			continue;
		}
		const candidate = copyRecord(archived);
		const decision = await resolveCandidate(database, state, 'households', candidate, true);
		const id = decision.copied ? decision.id : originalId;
		householdIds.set(originalId, id);
		if (decision.action === 'write') {
			candidate.householdId = id;
			if (decision.copied) {
				candidate.localOnly = true;
				candidate.createdByUserId = profile.workosUserId;
				candidate.deletionState = 'active';
				candidate.deletedAt = null;
				addWrite(
					state,
					'memberships',
					localForkMembership(id, profile.workosUserId, archive.manifest.createdAt)
				);
			}
			addWrite(state, 'households', candidate);
		}
	}
	const knownHouseholdIds = new Set([
		...(await database.households.toCollection().primaryKeys()),
		...[...householdIds].flatMap(([original, mapped]) => (original === mapped ? [original] : []))
	]);

	const catalogCopies = await planCatalogRows(
		database,
		catalog,
		state,
		archive,
		profile.workosUserId,
		householdIds,
		taxonomyIds
	);

	const allRecipes = [...archive.recipes.recipes, ...(archive.deletedRecipes?.recipes ?? [])];
	for (const archived of allRecipes) {
		const ownerChanged = archived.ownerUserId !== profile.workosUserId;
		const preliminaryId = ownerChanged ? uuidv7() : archived.id;
		const withCatalog = (catalogIds: ReadonlyMap<string, string>) =>
			remapRecipe(
				archived,
				preliminaryId,
				profile.workosUserId,
				knownHouseholdIds,
				catalogIds,
				ownerChanged
			);
		let candidate = withCatalog(taxonomyIds);
		const decision = await resolveCandidate(database, state, 'recipes', candidate, true, () =>
			withCatalog(new Map())
		);
		const finalId = decision.id;
		recipeIds.set(archived.id, finalId);
		if (decision.action === 'write') {
			candidate = remapRecipe(
				archived,
				finalId,
				profile.workosUserId,
				knownHouseholdIds,
				taxonomyIds,
				ownerChanged || decision.copied
			);
			addWrite(state, 'recipes', candidate);
		}
	}

	const { versionIds, withheld } = await planRecipeVersions(database, state, archive, {
		recipeIds,
		ownerUserId: profile.workosUserId,
		remapContent: (recipe, recipeId, copied) =>
			remapRecipe(recipe, recipeId, profile.workosUserId, knownHouseholdIds, taxonomyIds, copied)
	});

	for (const archived of archive.meals.meals) {
		const householdId = householdIds.get(archived.householdId) ?? archived.householdId;
		const householdChanged = householdId !== archived.householdId;
		const preliminaryId = householdChanged ? uuidv7() : archived.id;
		const withCatalog = (catalogIds: ReadonlyMap<string, string>) =>
			remapMeal(archived, preliminaryId, householdId, recipeIds, catalogIds, householdChanged);
		let candidate = withCatalog(taxonomyIds);
		const decision = await resolveCandidate(database, state, 'meals', candidate, true, () =>
			withCatalog(new Map())
		);
		mealIds.set(archived.id, decision.id);
		if (decision.action === 'write') {
			candidate = remapMeal(
				archived,
				decision.id,
				householdId,
				recipeIds,
				taxonomyIds,
				householdChanged || decision.copied
			);
			addWrite(state, 'meals', candidate);
		}
	}

	for (const archived of archive.households.appliances) {
		const householdId = householdIds.get(archived.householdId) ?? archived.householdId;
		if (keepsSettings(householdId)) continue;
		const candidate = {
			...copyRecord(archived),
			id: householdId === archived.householdId ? archived.id : uuidv7(),
			householdId
		};
		const decision = await resolveCandidate(
			database,
			state,
			'householdAppliances',
			candidate,
			false
		);
		candidate.id = decision.id;
		if (decision.action === 'write') addWrite(state, 'householdAppliances', candidate);
	}

	for (const archived of archive.checkIns.checkIns) {
		const mappedMealId =
			archived.mealId === null ? null : (mealIds.get(archived.mealId) ?? archived.mealId);
		const mealChanged = mappedMealId !== archived.mealId;
		const candidate = {
			...copyRecord(archived),
			id: mealChanged ? uuidv7() : archived.id,
			mealId: mappedMealId,
			// A pin on a withheld version would show content the person kept out, so it pins nothing.
			recipeVersionId:
				archived.recipeVersionId !== null && withheld.has(archived.recipeVersionId)
					? null
					: mapId(versionIds, archived.recipeVersionId)
		};
		const decision = await resolveCandidate(database, state, 'mealCheckIns', candidate, true);
		candidate.id = decision.id;
		if (decision.action === 'write') addWrite(state, 'mealCheckIns', candidate);
	}

	const groceries = archivedGroceries(archive);
	for (const store of GROCERY_STORES) {
		for (const archived of groceries[store]) {
			const original = copyRecord(archived);
			const householdId = mapId(householdIds, original.householdId);
			const mealId = mapId(mealIds, original.mealId);
			const isSame = householdId === original.householdId && mealId === original.mealId;
			const id = isSame ? text(original.id) : uuidv7();
			const withCatalog = (catalogIds: ReadonlyMap<string, string>) => ({
				...original,
				id,
				householdId,
				...(store === 'groceryMarks' ? { mealId } : {}),
				foodId: mapId(catalogIds, original.foodId),
				unitId: mapId(catalogIds, original.unitId)
			});
			const candidate: Record<string, unknown> = withCatalog(taxonomyIds);
			const decision = await resolveCandidate(database, state, store, candidate, false, () =>
				withCatalog(new Map())
			);
			candidate.id = decision.id;
			if (decision.action === 'write') addWrite(state, store, candidate);
		}
	}

	for (const store of preferenceStores) {
		for (const archived of archive.preferences[store]) {
			const original = copyRecord(archived);
			const ownerChanged =
				original.workosUserId === archive.manifest.exporterWorkosUserId &&
				archive.manifest.exporterWorkosUserId !== profile.workosUserId;
			const householdChanged =
				typeof original.householdId === 'string' &&
				householdIds.get(original.householdId) !== original.householdId;
			const id = ownerChanged || householdChanged ? uuidv7() : text(original.id);
			const withCatalog = (catalogIds: ReadonlyMap<string, string>) =>
				remapTaxonomyRow(
					archived,
					store,
					profile.workosUserId,
					archive.manifest.exporterWorkosUserId,
					householdIds,
					catalogIds,
					id
				);
			const candidate = withCatalog(taxonomyIds);
			if (keepsSettings(candidate.householdId)) continue;
			const decision = await resolveCandidate(database, state, store, candidate, false, () =>
				withCatalog(new Map())
			);
			candidate.id = decision.id;
			if (decision.action === 'write') addWrite(state, store, candidate);
		}
	}

	dropUnusedCopies(catalog, state, catalogCopies);
	await planPictures(database, state, archive, {
		importerUserId: profile.workosUserId,
		newHouseholdIds: new Set(
			[...householdIds].flatMap(([archivedId, id]) => (archivedId === id ? [] : [id]))
		)
	});
	for (const user of archive.users.users) addWrite(state, 'userAttributions', copyRecord(user));
	validatePlannedUniqueness(state);
	await validatePlannedReferences(database, catalog, state);

	const summary = Object.fromEntries(
		[...state.writes.entries()].map(([store, rows]) => [store, rows.length])
	);
	return {
		profileId,
		importerWorkosUserId: profile.workosUserId,
		archiveCreatedAt: archive.manifest.createdAt,
		collisions: state.collisions,
		unresolvedCollisionIds: state.unresolved,
		warnings,
		writes: state.writes,
		replacements: state.replacements,
		seen: state.local,
		summary
	};
};

type PortableSyncDescriptor = {
	readonly entityKind: UserSyncEntityKind | HouseholdSyncEntityKind;
	readonly scopeKind: 'user' | 'household';
	readonly store: PortableImportStore;
	readonly conflictGroups: readonly string[];
};

const portableSyncDescriptors: readonly PortableSyncDescriptor[] = [
	...(
		Object.entries(USER_SYNC_ENTITY_DESCRIPTORS) as [UserSyncEntityKind, UserSyncEntityDescriptor][]
	).map(([entityKind, descriptor]) => ({
		entityKind,
		scopeKind: 'user' as const,
		store: descriptor.store as PortableImportStore,
		conflictGroups: descriptor.conflictGroups
	})),
	...(
		Object.entries(HOUSEHOLD_SYNC_ENTITY_DESCRIPTORS) as [
			HouseholdSyncEntityKind,
			HouseholdSyncEntityDescriptor
		][]
	).map(([entityKind, descriptor]) => ({
		entityKind,
		scopeKind: 'household' as const,
		store: descriptor.store as PortableImportStore,
		conflictGroups: descriptor.conflictGroups
	}))
];

const descriptorsByStore = Map.groupBy(portableSyncDescriptors, ({ store }) => store);

/** How a row syncs. A catalog store holds shared rows, and rows that a household keeps to itself. */
const descriptorFor = (
	store: PortableImportStore,
	row: Record<string, unknown>
): PortableSyncDescriptor | undefined => {
	const [first, ...others] = descriptorsByStore.get(store) ?? [];
	if (others.length === 0) return first;
	const scopeKind = catalogOwner(row)?.scopeKind;
	return [first, ...others].find((descriptor) => descriptor?.scopeKind === scopeKind);
};

const syncScopeKey = (scope: SyncRequestedScope): string =>
	`${scope.scopeKind}\u0000${scope.scopeId}`;

/**
 * New rows retain archive event times for backfill. Explicit replacements are new local intent,
 * so their clocks use the import time while content timestamps remain unchanged for re-imports.
 */
const importedAggregate = (
	descriptor: PortableSyncDescriptor,
	record: Record<string, unknown>,
	originDeviceId: string,
	mutationId: string,
	occurredAt: string = text(record.updatedAt)
): Record<string, unknown> => {
	const clock = { occurredAt, originDeviceId, mutationId };
	return {
		...record,
		schemaVersion: 1,
		conflictClocks: Object.fromEntries(descriptor.conflictGroups.map((group) => [group, clock]))
	};
};

/** Few enough rows to compare without stopping the page. */
const CHECKED_AT_ONCE = 50;

/** Whether a row is as the plan saw it. Sync can store the same revision with its fields in another order. */
const isUnchanged = (
	now: Record<string, unknown> | undefined,
	seen: Record<string, unknown> | undefined
): boolean =>
	JSON.stringify(now) === JSON.stringify(seen) ||
	(now !== undefined &&
		seen !== undefined &&
		now.revision === seen.revision &&
		portableRecordsEqual(now, seen));

/**
 * Whether a local row that `before` was made from changed or went away by the time of `after`. A row
 * that is new here needs no word: it shows as a match without a choice.
 */
export const changedBetween = async (
	database: MaalDatabase,
	before: PortableImportPlan,
	after: PortableImportPlan
): Promise<boolean> => {
	const pause = pauseInParts();
	for (const [store, rows] of before.seen) {
		for (const [id, row] of rows) {
			await pause();
			// Another choice can lead to a plan that never looked at this row.
			const now = after.seen.get(store)?.get(id) ?? (await database.table(store).get(id));
			if (!isUnchanged(now, row)) return true;
		}
	}
	return false;
};

/**
 * Someone can read the preview for minutes, and sync, another tab or a housemate goes on meanwhile.
 * Call it in the transaction that writes. It throws when a row the plan was made from changed, or when
 * something is in the place of a new one.
 */
const requireUnchanged = async (
	database: MaalDatabase,
	{ seen, writes }: PortableImportPlan
): Promise<void> => {
	const changed = () =>
		archiveError(
			'changed_since_plan',
			'commit archive import',
			'A record changed after the import was planned.'
		);
	for (const store of new Set([...seen.keys(), ...writes.keys()])) {
		// The names of people are never planned over the ones that are here.
		if (store === 'userAttributions') continue;
		const written = writes.get(store) ?? [];
		const before = seen.get(store);
		const ids = [
			...new Set([...(before?.keys() ?? []), ...written.map((row) => rowId(store, row))])
		];
		for (let start = 0; start < ids.length; start += CHECKED_AT_ONCE) {
			const part = ids.slice(start, start + CHECKED_AT_ONCE);
			const rows = (await database.table(store).bulkGet(part)) as (
				Record<string, unknown> | undefined
			)[];
			if (!part.every((id, index) => isUnchanged(rows[index], before?.get(id)))) throw changed();
		}
		const idByKey = new Map(written.map((row) => [naturalKey(store, row), rowId(store, row)]));
		const sameKey = await rowsWithNaturalKeys(database, store, written);
		if (sameKey.some((row) => idByKey.get(naturalKey(store, row)) !== rowId(store, row))) {
			throw changed();
		}
	}
};

/** Writes what is planned, or nothing and `changed_since_plan`. Then plan again with the same choices. */
export const commitPortableImport = async (
	database: MaalDatabase,
	plan: PortableImportPlan
): Promise<void> => {
	if (plan.unresolvedCollisionIds.length > 0) {
		throw archiveError(
			'unresolved_collision',
			'commit archive import',
			'Choose what to do with every collision before importing.'
		);
	}
	const device = await database.meta.get('deviceId');
	const originDeviceId = text(device?.value);
	if (!originDeviceId) {
		throw archiveError(
			'commit_failed',
			'commit archive import',
			'The local device identity is missing.'
		);
	}
	const importedAt = new Date().toISOString() as `${string}Z`;
	const slot = await database.authSlots.where('profileId').equals(plan.profileId).first();
	const authSlotId = slot?.authSlotId ?? `signed-out:${plan.profileId}`;
	const requestedScopes = new Map<string, SyncRequestedScope>();
	try {
		await runTrackedLocalCommit(database.name, 'commit archive import', () =>
			database.transaction('rw', database.tables, async () => {
				await requireUnchanged(database, plan);
				const writes = [...plan.writes].flatMap(([store, all]) =>
					[...Map.groupBy(all, (row) => descriptorFor(store, row))].map(([descriptor, rows]) => ({
						store,
						descriptor,
						rows
					}))
				);
				for (const { store, descriptor, rows } of writes) {
					if (store === 'userAttributions') {
						// The name someone has here comes from the server, and the archive's can be years old.
						const known = new Set(await database.userAttributions.toCollection().primaryKeys());
						const missing = rows.filter((row) => !known.has(rowId(store, row)));
						await database.table(store).bulkAdd(missing);
						continue;
					}
					if (!descriptor) {
						await database.table(store).bulkPut([...rows]);
						continue;
					}
					const replaced = plan.replacements.get(store);
					const prepared = rows.map((row) => ({
						row,
						mutationId: uuidv7(),
						replacement:
							replaced?.has(rowId(store, row)) &&
							(descriptor.entityKind !== 'meal_check_in' ||
								row.reporterUserId === plan.importerWorkosUserId)
					}));
					const aggregates = prepared.map(({ row, mutationId, replacement }) =>
						importedAggregate(
							descriptor,
							row,
							originDeviceId,
							mutationId,
							replacement ? importedAt : text(row.updatedAt)
						)
					);
					await database.table(store).bulkPut(aggregates);
					for (const { row, mutationId, replacement } of prepared) {
						const id = rowId(store, row);
						const scopeId =
							descriptor.scopeKind === 'user'
								? plan.importerWorkosUserId
								: descriptor.entityKind === 'meal_check_in'
									? ((await database.meals.get(text(row.mealId)))?.householdId ?? '')
									: text(row.householdId);
						if (!scopeId) continue;
						if (
							descriptor.scopeKind === 'household' &&
							(await database.households.get(scopeId))?.localOnly
						) {
							continue;
						}
						// Backfill handles historical rows. Only the reporter may push a check-in;
						// other reporters' imported projections remain subject to authoritative pulls.
						if (replacement) {
							await database.outbox
								.where('aggregateId')
								.equals(id)
								.filter(
									(intent) =>
										intent.scopeKind === descriptor.scopeKind &&
										intent.scopeId === scopeId &&
										intent.entityKind === descriptor.entityKind &&
										['pending', 'sending', 'quarantined'].includes(intent.status)
								)
								.delete();
							await database.outbox.add({
								mutationId,
								authSlotId,
								scopeKind: descriptor.scopeKind,
								scopeId,
								status: 'pending',
								occurredAt: importedAt,
								aggregateId: id,
								entityKind: descriptor.entityKind,
								conflictGroup: descriptor.conflictGroups[0]!,
								operation: row.deletedAt === null ? 'upsert' : 'delete',
								originDeviceId,
								payload: null,
								nextAttemptAt: importedAt,
								attempts: 0
							});
						}
						await database.backfillCheckpoints.delete([
							descriptor.scopeKind,
							scopeId,
							descriptor.entityKind
						]);
						const scope = { scopeKind: descriptor.scopeKind, scopeId };
						requestedScopes.set(syncScopeKey(scope), scope);
					}
				}
				const currentActiveHousehold = await database.uiState.get(
					activeHouseholdKey(plan.profileId)
				);
				if (!currentActiveHousehold) {
					const importedHousehold = plan.writes.get('households')?.[0];
					if (importedHousehold) {
						await database.uiState.put({
							key: activeHouseholdKey(plan.profileId),
							value: importedHousehold.householdId
						});
					}
				}
			})
		);
		if (requestedScopes.size > 0) {
			requestLocalSync({ databaseName: database.name, scopes: [...requestedScopes.values()] });
		}
	} catch (error) {
		if (error instanceof PortableArchiveError) throw error;
		throw archiveError(
			'commit_failed',
			'commit archive import',
			'The archive could not be saved. Existing local data was not changed.'
		);
	}
};
