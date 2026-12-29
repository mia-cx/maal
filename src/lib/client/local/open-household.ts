import type { MaalDatabase } from './database.js';
import { activeHouseholdKey } from './profiles.js';

/** Who uses this device now, in which household, and whether their session still works. */
export interface OpenHousehold {
	readonly profileId: string | null;
	readonly householdId: string | null;
	/** This person can create or join a household, which needs the server. */
	readonly canOnboard: boolean;
	/** The session to renew by signing in. `null` when signing in starts a new one. */
	readonly reauthSlotId: string | null;
}

/**
 * The open household, or the first one of the active profile when none was chosen yet. A live query
 * calls it from an `async` function, or Dexie misses some of what it reads.
 */
export const readOpenHousehold = async (database: MaalDatabase): Promise<OpenHousehold> => {
	const profileState = await database.uiState.get('activeProfileId');
	const profileId = typeof profileState?.value === 'string' ? profileState.value : null;
	if (!profileId) {
		return { profileId: null, householdId: null, canOnboard: false, reauthSlotId: null };
	}
	const profile = await database.profiles.get(profileId);
	const slot = await database.authSlots.where('profileId').equals(profileId).first();
	const authentication = {
		canOnboard:
			(profile?.authState === 'authenticated' || profile?.authState === 'stale') &&
			slot?.sessionState === 'authenticated',
		// Sign-out removes the server identity binding, so revoked slots need a fresh sign-in.
		reauthSlotId:
			profile && profile.authState !== 'signedOut' && slot?.sessionState !== 'revoked'
				? (slot?.authSlotId ?? null)
				: null
	};
	const householdState = await database.uiState.get(activeHouseholdKey(profileId));
	if (typeof householdState?.value === 'string') {
		return { profileId, householdId: householdState.value, ...authentication };
	}
	const firstMembership = profile
		? await database.memberships
				.where('workosUserId')
				.equals(profile.workosUserId)
				.filter(({ status }) => status !== 'revoked')
				.first()
		: null;
	return { profileId, householdId: firstMembership?.householdId ?? null, ...authentication };
};
