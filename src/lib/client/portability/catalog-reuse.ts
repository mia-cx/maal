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
import { catalogIdsInUse } from '$lib/client/local/catalog-usage.js';
import type { MaalDatabase } from '$lib/client/local/database.js';
import { readFoodAliases, readUnitAliases } from '$lib/client/taxonomy/alias-names.js';
import type { CatalogRow } from '$lib/domain/taxonomy/schema.js';
import { catalogViewer } from '$lib/domain/taxonomy/usable.js';

/** In dependency order: each store only refers to the ones before it, or to itself. */
export const CATALOG_STORES = [
	'units',
	'unitAliases',
	'foods',
	'foodAliases',
	'foodWeights'
] as const;
export type CatalogStore = (typeof CATALOG_STORES)[number];

/** Every catalog row on this device. Read it once for a whole import: it holds thousands of names. */
export const readLocalCatalog = async (database: MaalDatabase) => {
	const [units, unitAliases, foods, foodAliases, foodWeights] = await Promise.all([
		database.units.toArray(),
		readUnitAliases(database),
		database.foods.toArray(),
		readFoodAliases(database),
		database.foodWeights.toArray()
	]);
	return { units, unitAliases, foods, foodAliases, foodWeights };
};
export type LocalCatalog = Awaited<ReturnType<typeof readLocalCatalog>>;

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
	catalog: LocalCatalog,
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

	const ids = new Map(
		CATALOG_STORES.map((store) => [store, new Set(catalog[store].map(({ id }) => id))])
	);
	const inReview = CATALOG_STORES.flatMap((store) =>
		catalog[store].filter(({ status }) => status === 'in_review')
	);
	const barred = inReview.filter((row) => !isSafe(row));
	return {
		canPick,
		mayReuse: (store, id) => {
			if (!ids.get(store)!.has(id)) return false;
			const broughtAlong = catalogIdsInUse([{ foodId: id }], inReview);
			return !barred.some((row) => broughtAlong.has(row.id));
		}
	};
};
