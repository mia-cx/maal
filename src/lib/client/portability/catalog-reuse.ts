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
import { catalogIdsInUse, visibleSubmitters } from '$lib/client/local/catalog-usage.js';
import type { MaalDatabase } from '$lib/client/local/database.js';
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

export interface CatalogReuse {
	/** Whether a restored record may point at the row this device holds under this ID. */
	readonly mayReuse: (store: CatalogStore, id: string) => boolean;
	/** Whether the importer can already pick this person's rows, in at least one household. */
	readonly canPick: (userId: unknown) => boolean;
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
	const hasMember = (userId: unknown) => (householdId: string) =>
		activeMembers.get(householdId)?.some(({ workosUserId }) => workosUserId === userId) ?? false;
	const pickable: ReadonlySet<unknown> = visibleSubmitters(importerId, memberships);
	const canPick = (userId: unknown) => pickable.has(userId);
	/**
	 * Someone the importer shares a household with now, and whose rows each of the importer's
	 * households sees, detached ones included, so it does not matter which one a record is for.
	 */
	const isEverywhere = (userId: unknown) =>
		userId === importerId || (canPick(userId) && householdIds.every(hasMember(userId)));

	const ids = new Map<CatalogStore, ReadonlySet<string>>();
	const catalog: CatalogRow[] = [];
	for (const store of CATALOG_STORES) {
		const rows = (await database.table(store).toArray()) as CatalogRow[];
		ids.set(store, new Set(rows.map(({ id }) => id)));
		catalog.push(...rows);
	}
	const barred = catalog.filter(
		(row) => row.status === 'in_review' && !isEverywhere(row.submittedByUserId)
	);
	return {
		canPick,
		mayReuse: (store, id) => {
			if (!ids.get(store)!.has(id)) return false;
			const broughtAlong = catalogIdsInUse([{ foodId: id }], catalog);
			return !barred.some((row) => broughtAlong.has(row.id));
		}
	};
};
