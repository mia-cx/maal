import { createAuthSlotId } from '$lib/auth-slots/contracts.js';
import type { AuthSlotRecord } from '$lib/client/local/records.js';
import type { Profile } from '$lib/domain/household/contracts.js';

/**
 * Where signing in starts. It comes back to `returnTo`, which may name a place on the page.
 * `slotId` is the session of someone who was signed in before. Without it, a new one starts.
 */
export const signInHref = (
	slotId: string | null | undefined,
	returnTo: string,
	newSlotId: string = createAuthSlotId()
): string =>
	`/api/auth-slots/${slotId ?? newSlotId}/authorize?purpose=${slotId ? 'reauthenticate' : 'add-profile'}&returnTo=${encodeURIComponent(returnTo)}`;

/**
 * Where someone signs in again, or `null` while their session works. A session the server could not
 * check just now is `stale`, and may still be fine.
 */
export const signInAgainHref = (
	profile: Pick<Profile, 'authState'> | null | undefined,
	slot: Pick<AuthSlotRecord, 'authSlotId' | 'sessionState'> | null | undefined,
	returnTo: string
): string | null => {
	const ended = !slot || slot.sessionState === 'revoked';
	if (!ended && (profile?.authState === 'authenticated' || profile?.authState === 'stale')) {
		return null;
	}
	return signInHref(ended ? null : slot.authSlotId, returnTo);
};
