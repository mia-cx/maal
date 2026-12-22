/**
 * Decides which catalog rows on this device an import may point the restored records at, instead of
 * bringing in the archived row under a new ID (spec §9).
 *
 * Several people can share one device, and a row in review is private to its submitter's
 * households. Whatever a restored record points at goes into the next export and to the household.
 * So a row from someone else is reused only when the importer's records already use it, and it
 * reveals nothing the archive does not hold. Anything else would also tie the restored records to
 * a row that only its submitter can sync.
 */
import { catalogIdsInUse } from '$lib/client/local/catalog-usage.js';
import type { MaalDatabase } from '$lib/client/local/database.js';
import type { PortableArchive } from '$lib/domain/portability/schema.js';
import type { CatalogRow } from '$lib/domain/taxonomy/schema.js';

/** In dependency order: each store only refers to the ones before it, or to itself. */
export const CATALOG_STORES = [
	'units',
	'unitAliases',
	'foods',
	'foodAliases',
	'foodWeights'
] as const;
export type CatalogStore = (typeof CATALOG_STORES)[number];

/** The fields that hold another catalog row's ID. `correctsId` names a row in the same store. */
export const CATALOG_REFERENCES = {
	foodId: 'foods',
	mergedIntoId: 'foods',
	unitId: 'units',
	baseUnitId: 'units',
	defaultMeasureUnitId: 'units',
	defaultMeasureBaseUnitId: 'units',
	correctsId: null
} as const satisfies Record<string, CatalogStore | null>;

/** An export takes a food's or unit's names and weights along with it, so they count as part of it. */
const PARENT_FIELD = {
	unitAliases: 'unitId',
	foodAliases: 'foodId',
	foodWeights: 'foodId'
} as const satisfies Partial<Record<CatalogStore, keyof typeof CATALOG_REFERENCES>>;

const BOOKKEEPING = new Set([
	'schemaVersion',
	'revision',
	'createdAt',
	'updatedAt',
	'conflictClocks'
]);

type Row = Readonly<Record<string, unknown>>;

/** What a row says, whatever its revision. */
const contentOf = (row: Row): string =>
	JSON.stringify(
		Object.entries(row)
			.filter(([field]) => !BOOKKEEPING.has(field))
			.toSorted(([left], [right]) => (left < right ? -1 : 1))
	);

const keyOf = (store: CatalogStore, id: unknown): string => `${store}\u0000${String(id)}`;

/** A base unit goes before the units that convert to it. */
export const baseUnitsFirst = <T extends Row>(rows: readonly T[]): T[] =>
	rows.toSorted(
		(left, right) => Number(right.baseUnitId === right.id) - Number(left.baseUnitId === left.id)
	);

/** The people whose rows every household of the importer sees anyway, and the importer. */
const trustedSubmitters = async (
	database: MaalDatabase,
	importerId: string
): Promise<Set<unknown>> => {
	const memberships = await database.memberships.toArray();
	const households = memberships.filter(
		({ workosUserId, status }) => workosUserId === importerId && status !== 'revoked'
	);
	const isActiveIn = (userId: string, household: string) =>
		memberships.some(
			(row) =>
				row.workosUserId === userId && row.householdId === household && row.status === 'active'
		);
	// Someone without a household shares nothing, although `every` holds for an empty list.
	if (households.length === 0) return new Set([importerId]);
	return new Set([
		importerId,
		...memberships
			.map(({ workosUserId }) => workosUserId)
			.filter((userId) => households.every(({ householdId }) => isActiveIn(userId, householdId)))
	]);
};

/** The importer's own records and those of their households. */
const importerRecords = async (
	database: MaalDatabase,
	importerId: string
): Promise<readonly unknown[]> => {
	const householdIds = (await database.memberships.toArray())
		.filter(({ workosUserId, status }) => workosUserId === importerId && status !== 'revoked')
		.map(({ householdId }) => householdId);
	return Promise.all([
		database.recipes.where('ownerUserId').equals(importerId).toArray(),
		database.userFoodPreferences.where('workosUserId').equals(importerId).toArray(),
		database.userFoodDisplayPreferences.where('workosUserId').equals(importerId).toArray(),
		database.userUnitDisplayPreferences.where('workosUserId').equals(importerId).toArray(),
		database.meals.where('householdId').anyOf(householdIds).toArray(),
		database.householdFoodDisplayPreferences.where('householdId').anyOf(householdIds).toArray(),
		database.householdUnitDisplayPreferences.where('householdId').anyOf(householdIds).toArray()
	]);
};

/** Returns whether an import may use the row this device holds under an archived ID. */
export const catalogReuse = async (
	database: MaalDatabase,
	archive: PortableArchive,
	importerId: string
): Promise<(store: CatalogStore, id: string) => boolean> => {
	const trusted = await trustedSubmitters(database, importerId);
	const isShared = (row: Row) =>
		row.status === 'in_production' || trusted.has(row.submittedByUserId);
	const archived = new Set(
		CATALOG_STORES.flatMap((store) =>
			archive.taxonomy[store].map((row) => `${store}\u0000${contentOf(row)}`)
		)
	);
	const isInArchive = (store: CatalogStore, row: Row) =>
		archived.has(`${store}\u0000${contentOf(row)}`);

	const local = new Map<CatalogStore, readonly Row[]>();
	for (const store of CATALOG_STORES) {
		local.set(store, baseUnitsFirst((await database.table(store).toArray()) as Row[]));
	}

	const inUse = catalogIdsInUse(
		await importerRecords(database, importerId),
		[...local.values()].flat() as unknown as CatalogRow[]
	);

	// Foods and units whose submitter has a name or weight for them that the archive does not hold.
	const submitters = new Map(
		(['units', 'foods'] as const).flatMap((store) =>
			local.get(store)!.map((row) => [keyOf(store, row.id), row.submittedByUserId] as const)
		)
	);
	const revealsMore = new Set<string>();
	for (const [store, field] of Object.entries(PARENT_FIELD) as [
		keyof typeof PARENT_FIELD,
		(typeof PARENT_FIELD)[keyof typeof PARENT_FIELD]
	][]) {
		for (const row of local.get(store)!) {
			const parent = keyOf(CATALOG_REFERENCES[field], row[field]);
			if (submitters.get(parent) !== row.submittedByUserId) continue;
			if (!isShared(row) && !isInArchive(store, row)) revealsMore.add(parent);
		}
	}

	const reusable = new Set<string>();
	for (const store of CATALOG_STORES) {
		for (const row of local.get(store)!) {
			const key = keyOf(store, row.id);
			const refersToReusable = Object.entries(CATALOG_REFERENCES).every(([field, target]) => {
				const reference = row[field];
				return (
					reference === undefined ||
					reference === null ||
					reference === row.id ||
					reusable.has(keyOf(target ?? store, reference))
				);
			});
			const isUnchanged = isInArchive(store, row) && refersToReusable && !revealsMore.has(key);
			if (isShared(row) || (inUse.has(String(row.id)) && isUnchanged)) reusable.add(key);
		}
	}
	return (store, id) => reusable.has(keyOf(store, id));
};
