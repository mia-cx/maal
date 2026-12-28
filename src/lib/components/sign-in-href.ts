import { createAuthSlotId } from '$lib/auth-slots/contracts.js';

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
