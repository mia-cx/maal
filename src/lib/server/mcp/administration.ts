import {
	nameWithoutAddress,
	type HouseholdMemberIdentity
} from '$lib/domain/household/administration.js';
import type {
	HouseholdInviteSummary,
	HouseholdRole,
	Membership
} from '$lib/domain/household/contracts.js';
import { createInviteCode, type InviteExpiryDays } from '$lib/domain/household/invites.js';
import {
	createWorkOSHouseholdIdentityAdapter,
	type HouseholdIdentityAdapter
} from '$lib/server/household-administration/identity.js';
import { HouseholdAdministrationRepository } from '$lib/server/household-administration/repository.js';
import { HouseholdAdministrationService } from '$lib/server/household-administration/service.js';

import type { McpPrincipal } from './contracts.js';

/** A household member as an agent sees them. */
export interface McpHouseholdMember {
	/** Null when Maal knows no name for them. */
	readonly name: string | null;
	readonly roleSlug: HouseholdRole;
	readonly userId: string;
	readonly membershipId: string;
	readonly isKeyOwner: boolean;
}

/**
 * Someone's name for an agent. The app shows an email address or an ID for a person without a name,
 * and some people sign up with their address as their name. An agent gets neither.
 */
const nameForAgent = ({ workosUserId, displayName }: HouseholdMemberIdentity): string | null =>
	displayName === workosUserId ? null : nameWithoutAddress(displayName);

export interface McpHouseholdAdministrationPort {
	listMembers(householdId: string): Promise<readonly McpHouseholdMember[]>;
	createInvite(input: {
		householdId: string;
		roleSlug: HouseholdRole;
		expiresInDays: InviteExpiryDays;
		maxUses: number | null;
	}): Promise<{ readonly code: string; readonly invite: HouseholdInviteSummary }>;
	revokeInvite(householdId: string, inviteId: string): Promise<HouseholdInviteSummary>;
	updateMemberRole(
		householdId: string,
		membershipId: string,
		roleSlug: HouseholdRole
	): Promise<Membership>;
	removeMember(householdId: string, membershipId: string): Promise<void>;
}

export const createMcpHouseholdAdministrationPort = (
	principal: McpPrincipal,
	environment: Env,
	identity: HouseholdIdentityAdapter = createWorkOSHouseholdIdentityAdapter(environment)
): McpHouseholdAdministrationPort => {
	const service = new HouseholdAdministrationService(
		new HouseholdAdministrationRepository(environment.DB),
		identity
	);
	const actor = {
		authSlotId: principal.keyId,
		workosUserId: principal.ownerUserId,
		activeOrganizationIds: principal.effectiveHouseholds.map(({ householdId }) => householdId)
	};
	return {
		listMembers: async (householdId) =>
			(await service.listMembers(actor, householdId)).map(({ membership, user }) => ({
				name: nameForAgent(user),
				roleSlug: membership.roleSlug,
				userId: membership.workosUserId,
				membershipId: membership.id,
				isKeyOwner: membership.workosUserId === principal.ownerUserId
			})),
		async createInvite(input) {
			const code = createInviteCode();
			const invite = await service.createInvite({
				actor,
				householdId: input.householdId,
				request: { ...input, code }
			});
			return { code, invite };
		},
		revokeInvite: (householdId, inviteId) => service.revokeInvite({ actor, householdId, inviteId }),
		updateMemberRole: (householdId, membershipId, roleSlug) =>
			service.updateMemberRole({ actor, householdId, membershipId, roleSlug }),
		removeMember: (householdId, membershipId) =>
			service.removeMember({ actor, householdId, membershipId })
	};
};
