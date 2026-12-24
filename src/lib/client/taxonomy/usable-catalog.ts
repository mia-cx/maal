import { visibleSubmitters } from '$lib/client/local/catalog-usage.js';
import type { Membership } from '$lib/domain/household/contracts.js';
import type { CatalogRow } from '$lib/domain/taxonomy/schema.js';

/**
 * Keeps the catalog rows someone can pick: what is in production, and what they and the members they
 * share a household with have in review (spec §5.5). A correction is left out, because it changes
 * another row.
 */
export const usableRows = (
	workosUserId: string,
	memberships: readonly Pick<Membership, 'householdId' | 'workosUserId' | 'status'>[]
): (<T extends CatalogRow>(rows: readonly T[]) => T[]) => {
	const members = visibleSubmitters(workosUserId, memberships);
	return (rows) =>
		rows.filter(
			(row) =>
				row.deletedAt === null &&
				row.correctsId === null &&
				(row.status === 'in_production' ||
					(row.submittedByUserId !== null && members.has(row.submittedByUserId)))
		);
};
