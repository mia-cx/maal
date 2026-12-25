import type { MaalDatabase } from '$lib/client/local/database.js';
import { readPlanGrants } from '$lib/client/plan-grants.js';
import { billingCapabilityIsEnabledAt } from '$lib/domain/billing/capability.js';

export interface LocalUserSyncCapability {
	readonly enabled: boolean;
	readonly stale: boolean;
	readonly householdId: string | null;
}

/** Whether this person's own data may sync, by the Worker's rule: any household with a plan will do. */
export const resolveLocalUserSyncCapability = async (
	database: MaalDatabase,
	workosUserId: string,
	now = new Date()
): Promise<LocalUserSyncCapability> => {
	const memberships = await database.memberships
		.where('[workosUserId+status]')
		.equals([workosUserId, 'active'])
		.toArray();
	const grants = await readPlanGrants(database, workosUserId);

	for (const membership of memberships) {
		const capability = await database.billingCapabilities.get(membership.householdId);
		const paid =
			capability !== undefined && billingCapabilityIsEnabledAt(capability, now.getTime());
		if (!paid && !grants[membership.householdId]) continue;
		return {
			enabled: true,
			stale: capability?.stale ?? false,
			householdId: membership.householdId
		};
	}

	return { enabled: false, stale: false, householdId: null };
};
