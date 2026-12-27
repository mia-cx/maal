/**
 * Decides which catalog rows on this device an import may point restored records at, instead of
 * bringing in the archived row under a new ID (spec §9).
 *
 * Several people can share one device, and a row in review is private to its submitter's
 * households. Whatever a restored record points at goes into the next export and to the household,
 * together with every row that one needs. So a restored record never points at, or leads to, a row
 * from someone outside any of the importer's households: that person may have changed it since the
 * archive was made, and only they can sync it.
 */
import { catalogIdsInUse, catalogViewer } from '$lib/client/local/catalog-usage.js';
import type { MaalDatabase } from '$lib/client/local/database.js';
import { readFoodAliases, readUnitAliases } from '$lib/client/taxonomy/alias-names.js';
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

/** Every row of one kind on this device, with the ones that ship. */
export const readCatalogRows = (
	database: MaalDatabase,
	store: CatalogStore
): PromiseLike<readonly CatalogRow[]> => {
	if (store === 'foodAliases') return readFoodAliases(database);
	if (store === 'unitAliases') return readUnitAliases(database);
	return database.table(store).toArray();
};

const BOOKKEEPING = new Set([
	'schemaVersion',
	'revision',
	'createdAt',
	'updatedAt',
	'conflictClocks'
]);

/** What a row says, whatever its revision. A shared row can lack `householdId`, which says the same. */
export const contentOf = (row: object): string =>
	JSON.stringify(
		Object.entries(row)
			.filter(
				([field, value]) => !BOOKKEEPING.has(field) && !(field === 'householdId' && value === null)
			)
			.toSorted(([left], [right]) => (left < right ? -1 : 1))
	);

export interface CatalogReuse {
	/** Whether a restored record may point at the row this device holds under this ID. */
	readonly mayReuse: (store: CatalogStore, id: string) => boolean;
	/** Whether the importer can already pick this row, in at least one household. */
	readonly canPick: ReturnType<typeof catalogViewer>;
}

export const catalogReuse = async (
	database: MaalDatabase,
	importerId: string
): Promise<CatalogReuse> => {
	const memberships = await database.memberships.toArray();
	const householdIds = memberships
		.filter(({ workosUserId, status }) => workosUserId === importerId && status !== 'revoked')
		.map(({ householdId }) => householdId);
	const activeMembers = Map.groupBy(
		memberships.filter(({ status }) => status === 'active'),
		({ householdId }) => householdId
	);
	const hasMember = (userId: string | null) => (householdId: string) =>
		activeMembers.get(householdId)?.some(({ workosUserId }) => workosUserId === userId) ?? false;
	const canPick = catalogViewer(importerId, memberships);
	/**
	 * A row from someone the importer shares a household with now, and that each of the importer's
	 * households sees, detached ones included, so it does not matter which one a record is for. A
	 * row that a household keeps never travels with a record, so it only has to be the importer's.
	 */
	const isSafe = (row: CatalogRow) =>
		canPick(row) &&
		(typeof row.householdId === 'string' ||
			row.submittedByUserId === importerId ||
			householdIds.every(hasMember(row.submittedByUserId)));

	const ids = new Map<CatalogStore, ReadonlySet<string>>();
	const catalog: CatalogRow[] = [];
	for (const store of CATALOG_STORES) {
		const rows = await readCatalogRows(database, store);
		ids.set(store, new Set(rows.map(({ id }) => id)));
		catalog.push(...rows);
	}
	const barred = catalog.filter((row) => row.status === 'in_review' && !isSafe(row));
	return {
		canPick,
		mayReuse: (store, id) => {
			if (!ids.get(store)!.has(id)) return false;
			const broughtAlong = catalogIdsInUse([{ foodId: id }], catalog);
			return !barred.some((row) => broughtAlong.has(row.id));
		}
	};
};
