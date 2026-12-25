import type { MaalDatabase } from '$lib/client/local/database.js';
import { householdPermissionValues } from '$lib/domain/household/contracts.js';

const timestamp = '2026-08-01T08:00:00.000Z';

/** Commands read who is acting from the auth slot, so a device needs one before it can change anything. */
export const signIn = (
	database: MaalDatabase,
	authSlotId = 'slot-alice',
	workosUserId = 'user_alice'
): Promise<string> =>
	database.authSlots.put({
		authSlotId,
		profileId: `profile-of-${authSlotId}`,
		workosUserId,
		sessionState: 'authenticated',
		lastRefreshedAt: timestamp,
		lastVerifiedAt: timestamp,
		nextRetryAt: null,
		retryCount: 0
	});

/** Makes someone a member who may change everything in the household. */
export const joinHousehold = (
	database: MaalDatabase,
	householdId: string,
	workosUserId = 'user_alice'
): Promise<string> =>
	database.memberships.put({
		membershipId: `${householdId}:${workosUserId}`,
		householdId,
		workosUserId,
		roleSlug: 'admin',
		permissions: householdPermissionValues,
		status: 'active',
		directoryManaged: false,
		workosCreatedAt: timestamp,
		lastVerifiedAt: timestamp,
		updatedAt: timestamp,
		detachedAt: null,
		denialCode: null,
		source: 'workos'
	});
