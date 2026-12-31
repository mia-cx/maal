import type { MaalDatabase } from '$lib/client/local/database.js';
import { activeHouseholdKey, readActiveProfile } from '$lib/client/local/profiles.js';
import { readPlanGrants } from '$lib/client/plan-grants.js';
import { billingCapabilityIsEnabledAt, householdHasPlan } from '$lib/domain/billing/capability.js';
import type {
	BillingCapability,
	BillingPrice,
	PlanPrice,
	Refund
} from '$lib/domain/billing/contracts.js';
import type { PlanGrant } from '$lib/domain/billing/grants.js';
import { hasCachedPermission } from '$lib/domain/household/permissions.js';

/** A household's Maal plan as this device last heard it, for one of its members. */
export interface HouseholdPlan {
	readonly capability: BillingCapability | null;
	readonly planGrant: PlanGrant | undefined;
	/** Empty until this device fetched them once. */
	readonly prices: readonly BillingPrice[];
	/** What the running trial costs after it, when that price is no longer on sale. */
	readonly runningPrice: PlanPrice | null;
	readonly trialAvailable: boolean;
	/** They or this household got their money back twice, so only support can let a new plan start. */
	readonly newPlanRefused: boolean;
	/** What they paid while the household already had this plan. It is on its way back to them. */
	readonly paidBack: Refund | null;
	/** The household as a whole has a plan, so nobody is offered one. */
	readonly hasPlan: boolean;
	/** This person can use what needs a plan now, also through a grant of their own. */
	readonly coversMember: boolean;
	/** The household exists only on this device, where a plan has nothing to sync. */
	readonly localOnly: boolean;
	readonly canManage: boolean;
	/** There is no plan, and this person may start one. */
	readonly canStart: boolean;
	/** Someone else who manages the household, by name. */
	readonly managerName: string | null;
}

interface StoredPlans {
	readonly prices?: readonly BillingPrice[];
	readonly runningPrice?: PlanPrice | null;
	readonly trialAvailable?: boolean;
	readonly newPlanRefused?: boolean;
	readonly paidBack?: Refund | null;
}

/** Everyone else who manages the household. The name is `null` when this device doesn't know it. */
export const readOtherManagers = async (
	database: MaalDatabase,
	householdId: string,
	exceptUserId: string
): Promise<{ workosUserId: string; roleSlug: string; name: string | null }[]> => {
	const members = await database.memberships.where('householdId').equals(householdId).toArray();
	const managers = members.filter(
		(member) =>
			member.workosUserId !== exceptUserId && hasCachedPermission(member, 'households:write')
	);
	return Promise.all(
		managers.map(async ({ workosUserId, roleSlug }) => {
			const [profile, attribution] = await Promise.all([
				database.profiles.where('workosUserId').equals(workosUserId).first(),
				database.userAttributions.get(workosUserId)
			]);
			const name = profile?.displayName ?? attribution?.displayName ?? null;
			return { workosUserId, roleSlug, name };
		})
	);
};

/** Reads only this device, so an offer of a plan never needs the network. */
export const readHouseholdPlan = async (
	database: MaalDatabase,
	householdId: string,
	workosUserId: string
): Promise<HouseholdPlan | null> => {
	const [household, membership, capability, meta, grants] = await Promise.all([
		database.households.get(householdId),
		database.memberships
			.where('[householdId+workosUserId]')
			.equals([householdId, workosUserId])
			.first(),
		database.billingCapabilities.get(householdId),
		database.remoteProjectionMeta.get(`billing:${householdId}`),
		readPlanGrants(database, workosUserId)
	]);
	if (!household) return null;
	const {
		prices = [],
		runningPrice = null,
		trialAvailable = false,
		newPlanRefused = false,
		paidBack = null
	} = (meta?.value ?? {}) as StoredPlans;
	const planGrant = grants[householdId];
	const hasPlan = householdHasPlan(capability, planGrant);
	const { localOnly } = household;
	const canManage = !localOnly && hasCachedPermission(membership, 'households:write');
	const managers = canManage ? [] : await readOtherManagers(database, householdId, workosUserId);
	return {
		capability: capability ?? null,
		planGrant,
		prices,
		runningPrice,
		trialAvailable,
		newPlanRefused,
		paidBack,
		hasPlan,
		coversMember:
			planGrant !== undefined ||
			(capability !== undefined && billingCapabilityIsEnabledAt(capability, Date.now())),
		localOnly,
		canManage,
		canStart: canManage && !hasPlan && household.deletionState === 'active',
		managerName: managers.find(({ name }) => name)?.name ?? null
	};
};

/** The plan of the household that is open now, or `null` without one. */
export const readActiveHouseholdPlan = async (
	database: MaalDatabase
): Promise<HouseholdPlan | null> => {
	const profile = await readActiveProfile(database);
	if (!profile) return null;
	const householdId = (await database.uiState.get(activeHouseholdKey(profile.profileId)))?.value;
	return typeof householdId === 'string'
		? readHouseholdPlan(database, householdId, profile.workosUserId)
		: null;
};
