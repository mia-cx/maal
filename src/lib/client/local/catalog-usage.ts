import type { Membership } from '$lib/domain/household/contracts.js';
import type { CatalogRow } from '$lib/domain/taxonomy/schema.js';

const CATALOG_REFERENCE = /(?:food|unit|alias)Id$|^(?:correctsId|mergedIntoId)$/i;

/** Adds the IDs of every catalog row that `value` refers to, at any depth. */
export const collectCatalogIds = (value: unknown, ids: Set<string>): void => {
	if (Array.isArray(value)) {
		for (const item of value) collectCatalogIds(item, ids);
		return;
	}
	if (typeof value !== 'object' || value === null) return;
	for (const [key, field] of Object.entries(value)) {
		if (typeof field === 'string' && CATALOG_REFERENCE.test(key)) ids.add(field);
		else collectCatalogIds(field, ids);
	}
};

/**
 * Whose rows in review a person can pick: their own, and those of everyone they are in a household
 * with now. A detached member keeps an old copy of the household, but shares nothing new with it.
 */
export const visibleSubmitters = (
	viewerId: string,
	memberships: readonly Pick<Membership, 'householdId' | 'workosUserId' | 'status'>[]
): ReadonlySet<string> => {
	const active = memberships.filter(({ status }) => status === 'active');
	const shared = new Set(
		active
			.filter(({ workosUserId }) => workosUserId === viewerId)
			.map(({ householdId }) => householdId)
	);
	return new Set([
		viewerId,
		...active
			.filter(({ householdId }) => shared.has(householdId))
			.map(({ workosUserId }) => workosUserId)
	]);
};

/** The food or unit that an alias or weight describes. */
const describedId = (row: CatalogRow): string | null =>
	'foodId' in row ? row.foodId : 'unitId' in row ? row.unitId : null;

/**
 * IDs of the catalog rows `records` need: those they refer to, what those refer to in turn, and the
 * names and weights a food's or unit's own submitter gave it. A correction is only a proposal, so a
 * food does not need the corrections about it.
 */
export const catalogIdsInUse = (
	records: readonly unknown[],
	catalog: readonly CatalogRow[]
): Set<string> => {
	const used = new Set<string>();
	collectCatalogIds(records, used);
	const inReview = catalog.filter(({ status }) => status === 'in_review');
	const submitters = new Map(inReview.map((row) => [row.id, row.submittedByUserId]));
	let before: number;
	do {
		before = used.size;
		for (const row of inReview) {
			const described = describedId(row);
			if (
				described !== null &&
				row.correctsId === null &&
				used.has(described) &&
				submitters.get(described) === row.submittedByUserId
			) {
				used.add(row.id);
			}
			if (used.has(row.id)) collectCatalogIds(row, used);
		}
	} while (used.size > before);
	return used;
};
