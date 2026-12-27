import type { RequestEvent } from '@sveltejs/kit';

import { ACCOUNT_DELETION_PENDING } from '$lib/domain/account-deletion.js';
import { pendingAccountDeletion } from '$lib/server/account-deletion/status.js';
import {
	authSlotAdapterFor,
	authSlotCookieName,
	routeSlotId,
	type LiveWorkOSMembership
} from '$lib/server/auth-slots/index.js';
import {
	endAbsentMemberships,
	readStoredMemberships
} from '$lib/server/household-administration/memberships.js';

import { ServerSyncUnauthenticated } from './errors.js';

export interface AuthenticatedSyncSlot {
	readonly authSlotId: string;
	readonly workosUserId: string;
	readonly activeOrganizationIds: readonly string[];
	readonly activeMemberships: readonly LiveWorkOSMembership[];
}

/**
 * Signs the request in and asks WorkOS for the person's current memberships. With `shares`, what the
 * request writes also goes to the person's households in D1. Then a membership that WorkOS no longer
 * lists ends first, because the person was removed outside Maal and that household must not get it.
 * When WorkOS doesn't answer, this throws and no membership ends.
 */
export const authenticateSyncSlot = async (
	event: Pick<RequestEvent, 'cookies' | 'params' | 'platform'>,
	{ shares = false } = {}
): Promise<AuthenticatedSyncSlot> => {
	const authSlotId = routeSlotId(event);
	const sealedSession = event.cookies.get(authSlotCookieName(authSlotId));
	if (!sealedSession) {
		throw new ServerSyncUnauthenticated({
			code: 'auth_slot_missing',
			message: 'The selected auth slot has no session.'
		});
	}
	const adapter = authSlotAdapterFor(event.platform?.env);
	const authentication = await adapter.authenticate(sealedSession);
	if (!authentication.authenticated) {
		throw new ServerSyncUnauthenticated({
			code: 'auth_slot_expired',
			message: 'The selected auth slot must be reauthenticated.'
		});
	}
	// Every caller refuses a request without D1 itself.
	const database = event.platform?.env.DB;
	const deletion = database ? await pendingAccountDeletion(database, authentication.user.id) : null;
	if (deletion) {
		throw new ServerSyncUnauthenticated({
			code: ACCOUNT_DELETION_PENDING,
			message: 'This account is being deleted.',
			recoverableUntil: deletion.recoverableUntil
		});
	}
	const workosUserId = authentication.user.id;
	const stored = database && shares ? await readStoredMemberships(database, { workosUserId }) : [];
	const activeMemberships = await adapter.listActiveMemberships(workosUserId);
	if (database) {
		await endAbsentMemberships(
			database,
			stored,
			activeMemberships.map(({ householdId }) => ({ householdId, workosUserId })),
			new Date().toISOString()
		);
	}
	return {
		authSlotId,
		workosUserId,
		activeOrganizationIds: activeMemberships.map(({ householdId }) => householdId),
		activeMemberships
	};
};
