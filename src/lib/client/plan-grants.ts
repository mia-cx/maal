import type { Collection } from 'dexie';

import type { MaalDatabase } from '$lib/client/local/database.js';
import type { AuthSlotRecord } from '$lib/client/local/records.js';
import type { PlanGrant } from '$lib/domain/billing/grants.js';

/**
 * This person's WorkOS grants of the Maal plan by household, as this device last heard. Someone who
 * signed out has none here: nothing syncs for them until they sign in again.
 */
export const readPlanGrants = async (
	database: MaalDatabase,
	workosUserId: string
): Promise<Readonly<Record<string, PlanGrant>>> => {
	const slot = await database.authSlots.where('workosUserId').equals(workosUserId).first();
	return slot && slot.sessionState !== 'revoked' ? (slot.planGrants ?? {}) : {};
};

/** Records the grant for one household on the selected slots, or removes it when there is none. */
export const setPlanGrant = (
	slots: Collection<AuthSlotRecord, string>,
	householdId: string,
	grant: PlanGrant | undefined
): Promise<number> =>
	slots.modify((slot) => {
		const grants = { ...slot.planGrants };
		delete grants[householdId];
		slot.planGrants = grant ? { ...grants, [householdId]: grant } : grants;
	});
