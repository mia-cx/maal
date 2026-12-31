/** Who can pick which catalog rows (spec §5.5). The device and the agent tools share these rules. */
import type { Membership } from '$lib/domain/household/contracts.js';

import { catalogOwner, type CatalogRow } from './schema.js';

type MembershipFacts = Pick<Membership, 'householdId' | 'workosUserId' | 'status'>;
export type OwnedRow = Parameters<typeof catalogOwner>[0];

/**
 * The one rule for who can pick a row that is in review (spec §5.5). A person can pick what they and
 * the people they are in a household with now submitted, and what those households keep to
 * themselves. A detached member keeps an old copy of the household, but shares nothing new with it.
 * Pass the memberships of one household to leave out what the person's other households keep.
 */
export const catalogViewer = (
	viewerId: string,
	memberships: readonly MembershipFacts[]
): ((row: OwnedRow) => boolean) => {
	const active = memberships.filter(({ status }) => status === 'active');
	const households = new Set(
		active
			.filter(({ workosUserId }) => workosUserId === viewerId)
			.map(({ householdId }) => householdId)
	);
	const submitters = new Set([
		viewerId,
		...active
			.filter(({ householdId }) => households.has(householdId))
			.map(({ workosUserId }) => workosUserId)
	]);
	return (row) => {
		const owner = catalogOwner(row);
		if (owner === null) return false;
		return (owner.scopeKind === 'household' ? households : submitters).has(owner.scopeId);
	};
};

/**
 * Keeps the catalog rows someone can pick: what is in production, and the rows in review that
 * `catalogViewer` lets them pick. A correction is left out, because it changes another row.
 */
export const usableRows = (
	...viewer: Parameters<typeof catalogViewer>
): (<T extends Pick<CatalogRow, 'deletedAt' | 'correctsId' | 'status'> & OwnedRow>(
	rows: readonly T[]
) => T[]) => {
	const canPick = catalogViewer(...viewer);
	return (rows) =>
		rows.filter(
			(row) =>
				row.deletedAt === null &&
				row.correctsId === null &&
				(row.status === 'in_production' || canPick(row))
		);
};
