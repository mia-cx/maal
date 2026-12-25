import type { Collection } from 'dexie';

import type { MaalDatabase } from '$lib/client/local/database.js';
import type { AuthSlotRecord } from '$lib/client/local/records.js';

/** The households where WorkOS grants this person the Maal plan, as this device last heard. */
export const readPlanGrants = async (
	database: MaalDatabase,
	workosUserId: string
): Promise<readonly string[]> =>
	(await database.authSlots.where('workosUserId').equals(workosUserId).first())
		?.grantedHouseholdIds ?? [];

/** Records or removes the grant for one household on the selected slots. */
export const setPlanGrant = (
	slots: Collection<AuthSlotRecord, string>,
	householdId: string,
	granted: boolean
): Promise<number> =>
	slots.modify((slot) => {
		const others = (slot.grantedHouseholdIds ?? []).filter((id) => id !== householdId);
		slot.grantedHouseholdIds = granted ? [...others, householdId] : others;
	});
