/**
 * Decides which catalog rows on this device an import may point the restored records at, instead of
 * bringing in the archived row under a new ID (spec §9).
 *
 * Several people can share one device, and a row in review is private to its submitter's
 * households. Whatever a restored record points at goes into the next export and to the household,
 * together with every row that one needs. So a row is reused only when everything it brings along
 * from someone else is in use by the importer's records already, and says what the archive says.
 * Anything else could reveal more than the archive holds, or tie the restored records to a row that
 * only its submitter can sync.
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

const BOOKKEEPING = new Set([
	'schemaVersion',
	'revision',
	'createdAt',
	'updatedAt',
	'conflictClocks'
]);

/** What a row says, whatever its revision. */
export const contentOf = (row: object): string =>
	JSON.stringify(
		Object.entries(row)
			.filter(([field]) => !BOOKKEEPING.has(field))
			.toSorted(([left], [right]) => (left < right ? -1 : 1))
	);

/** The importer's households, their own records, and those households' records. */
const readImporter = async (database: MaalDatabase, importerId: string) => {
	const memberships = await database.memberships.toArray();
	const householdIds = memberships
		.filter(({ workosUserId, status }) => workosUserId === importerId && status !== 'revoked')
		.map(({ householdId }) => householdId);
	const records = await Promise.all([
		database.recipes.where('ownerUserId').equals(importerId).toArray(),
		database.recipeVersions.filter(({ ownerUserId }) => ownerUserId === importerId).toArray(),
		database.userFoodPreferences.where('workosUserId').equals(importerId).toArray(),
		database.userFoodDisplayPreferences.where('workosUserId').equals(importerId).toArray(),
		database.userUnitDisplayPreferences.where('workosUserId').equals(importerId).toArray(),
		database.meals.where('householdId').anyOf(householdIds).toArray(),
		database.householdFoodDisplayPreferences.where('householdId').anyOf(householdIds).toArray(),
		database.householdUnitDisplayPreferences.where('householdId').anyOf(householdIds).toArray()
	]);
	const activeIn = Map.groupBy(
		memberships.filter(({ status }) => status === 'active'),
		({ workosUserId }) => workosUserId
	);
	const isActiveIn = (userId: string | null) => {
		const theirs = new Set(activeIn.get(userId ?? '')?.map(({ householdId }) => householdId));
		return (householdId: string) => theirs.has(householdId);
	};
	/** True for the importer, and for someone whose rows each of the importer's households sees. */
	const isTrusted = (userId: string | null): boolean =>
		userId === importerId || (householdIds.length > 0 && householdIds.every(isActiveIn(userId)));
	/** True for someone whose rows at least one of the importer's households sees. */
	const isHousemate = (userId: string | null): boolean => householdIds.some(isActiveIn(userId));
	return { records, isTrusted, isHousemate };
};

export interface CatalogReuse {
	/** Whether an import may use the row this device holds under an archived ID. */
	readonly mayReuse: (store: CatalogStore, id: string) => boolean;
	/** Whether the importer can already pick this person's rows. */
	readonly isHousemate: (userId: string | null) => boolean;
}

export const catalogReuse = async (
	database: MaalDatabase,
	archive: PortableArchive,
	importerId: string
): Promise<CatalogReuse> => {
	const { records, isTrusted, isHousemate } = await readImporter(database, importerId);
	const catalog: CatalogRow[] = [];
	const unchanged = new Set<CatalogRow>();
	const ids = new Map<CatalogStore, ReadonlySet<string>>();
	for (const store of CATALOG_STORES) {
		const rows = (await database.table(store).toArray()) as CatalogRow[];
		const archived = new Set(archive.taxonomy[store].map(contentOf));
		ids.set(store, new Set(rows.map(({ id }) => id)));
		catalog.push(...rows);
		for (const row of rows) if (archived.has(contentOf(row))) unchanged.add(row);
	}
	const inUse = catalogIdsInUse(records, catalog);
	/** Rows of others that a restored record must not bring along. */
	const barred = catalog.filter(
		(row) =>
			row.status === 'in_review' &&
			!isTrusted(row.submittedByUserId) &&
			!(unchanged.has(row) && inUse.has(row.id))
	);
	return {
		isHousemate,
		mayReuse: (store, id) => {
			if (!ids.get(store)!.has(id)) return false;
			const broughtAlong = catalogIdsInUse([{ foodId: id }], catalog);
			return !barred.some((row) => broughtAlong.has(row.id));
		}
	};
};
