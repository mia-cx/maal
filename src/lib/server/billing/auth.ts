import type { RequestEvent } from '@sveltejs/kit';
import { and, eq } from 'drizzle-orm';

import { ACCOUNT_DELETION_PENDING } from '$lib/domain/account-deletion.js';
import type { PlanGrant } from '$lib/domain/billing/grants.js';
import type { HouseholdPermission } from '$lib/domain/household/contracts.js';
import { expandWorkOSPermissions } from '$lib/domain/household/permissions.js';
import { pendingAccountDeletion } from '$lib/server/account-deletion/status.js';
import {
	authSlotAdapterFor,
	authSlotCookieName,
	routeSlotId
} from '$lib/server/auth-slots/index.js';
import { getDb } from '$lib/server/db/index.js';
import { householdMemberships } from '$lib/server/db/schema/index.js';

export interface BillingActor {
	readonly authSlotId: string;
	readonly workosUserId: string;
	readonly email: string;
	readonly organizationId: string | null;
	/** The actor's WorkOS grant in the household; see `LiveWorkOSMembership`. */
	readonly billingGrant: PlanGrant | undefined;
	/** The day up to which support forgave the actor's refunds; see `refundsForgivenOn` in `grants.ts`. */
	readonly refundsForgivenOn: string | undefined;
}

export const requireBillingActor = async (
	event: RequestEvent,
	householdId: string,
	permission: HouseholdPermission | null = 'households:write'
): Promise<BillingActor> => {
	const database = event.platform?.env.DB;
	if (!database) throw new BillingAuthorizationError('storage_unavailable');
	const authSlotId = routeSlotId(event);
	const sealedSession = event.cookies.get(authSlotCookieName(authSlotId));
	if (!sealedSession) throw new BillingAuthorizationError('reauth_required');
	const adapter = authSlotAdapterFor(event.platform?.env);
	const authentication = await adapter.authenticate(sealedSession);
	if (!authentication.authenticated) throw new BillingAuthorizationError('reauth_required');
	if (await pendingAccountDeletion(database, authentication.user.id)) {
		throw new BillingAuthorizationError(ACCOUNT_DELETION_PENDING);
	}

	const membership = (
		await getDb(database)
			.select({
				membershipId: householdMemberships.membershipId,
				roleSlug: householdMemberships.roleSlug,
				status: householdMemberships.status,
				permissions: householdMemberships.permissions
			})
			.from(householdMemberships)
			.where(
				and(
					eq(householdMemberships.householdId, householdId),
					eq(householdMemberships.workosUserId, authentication.user.id)
				)
			)
			.limit(1)
	)[0];
	if (membership?.status !== 'active') throw new BillingAuthorizationError('membership_inactive');
	const liveMembership = (await adapter.listActiveMemberships(authentication.user.id)).find(
		(row) => row.householdId === householdId
	);
	if (!liveMembership) throw new BillingAuthorizationError('membership_inactive');
	let permissions: unknown;
	try {
		permissions = JSON.parse(membership.permissions);
	} catch {
		throw new BillingAuthorizationError('membership_projection_invalid');
	}
	if (!Array.isArray(permissions)) throw new BillingAuthorizationError('permission_denied');
	const projectedPermissions = expandWorkOSPermissions(
		permissions.filter((value): value is string => typeof value === 'string')
	);
	if (
		membership.membershipId !== liveMembership.membershipId ||
		membership.roleSlug !== liveMembership.roleSlug ||
		(permission !== null &&
			(!projectedPermissions.includes(permission) ||
				!liveMembership.permissions.includes(permission)))
	) {
		throw new BillingAuthorizationError('permission_denied');
	}
	return {
		authSlotId,
		workosUserId: authentication.user.id,
		email: authentication.user.email,
		organizationId: authentication.organizationId,
		billingGrant: liveMembership.billingGrant,
		refundsForgivenOn: liveMembership.refundsForgivenOn
	};
};

export class BillingAuthorizationError extends Error {
	readonly _tag = 'BillingAuthorizationError';
	constructor(
		readonly reason:
			| 'storage_unavailable'
			| 'reauth_required'
			| typeof ACCOUNT_DELETION_PENDING
			| 'membership_inactive'
			| 'membership_projection_invalid'
			| 'permission_denied'
	) {
		super('This profile cannot manage billing for that household.');
	}
}
