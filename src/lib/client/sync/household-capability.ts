import type { MaalDatabase } from '$lib/client/local/database.js';
import { readPlanGrants } from '$lib/client/plan-grants.js';
import { billingCapabilityIsEnabledAt } from '$lib/domain/billing/capability.js';
import type { HouseholdPermission } from '$lib/domain/household/contracts.js';

export interface LocalHouseholdSyncCapability {
	readonly enabled: boolean;
	readonly stale: boolean;
	readonly membershipActive: boolean;
	readonly permissions: readonly HouseholdPermission[];
}

export const resolveLocalHouseholdSyncCapability = async (
	database: MaalDatabase,
	workosUserId: string,
	householdId: string,
	now = new Date()
): Promise<LocalHouseholdSyncCapability> => {
	const membership = await database.memberships
		.where('[householdId+workosUserId]')
		.equals([householdId, workosUserId])
		.first();
	if (
		!membership ||
		membership.status !== 'active' ||
		!membership.permissions.includes('meals:read')
	) {
		return { enabled: false, stale: false, membershipActive: false, permissions: [] };
	}
	const capability = await database.billingCapabilities.get(householdId);
	const paid = capability !== undefined && billingCapabilityIsEnabledAt(capability, now.getTime());
	const granted = (await readPlanGrants(database, workosUserId))[householdId] !== undefined;
	return {
		enabled: paid || granted,
		stale: capability?.stale ?? false,
		membershipActive: true,
		permissions: membership.permissions
	};
};
