import { activeHouseholdIds, newMemberCatalogStatements } from '$lib/server/sync/catalog.js';
import { endLeftoverLinks } from '$lib/server/sync/household-d1-repository.js';

/**
 * Call this before a batch that makes memberships of `workosUserId` active, and put the statements
 * it returns at the end of that batch. In every household where the person isn't active yet, it
 * first ends the links to their recipes that an earlier departure left behind, so nothing they
 * edited while away is shared (spec §4.3). The statements share what they have in review.
 */
export const prepareToJoin = async (
	database: D1Database,
	workosUserId: string,
	memberships: readonly { readonly membershipId: string; readonly householdId: string }[],
	now: string
): Promise<D1PreparedStatement[]> => {
	const current = new Set(await activeHouseholdIds(database, workosUserId));
	const joining = memberships.filter(({ householdId }) => !current.has(householdId));
	for (const { householdId } of joining) {
		await endLeftoverLinks(database, { householdId, ownerUserId: workosUserId, receivedAt: now });
	}
	return newMemberCatalogStatements(database, workosUserId, joining, now);
};
