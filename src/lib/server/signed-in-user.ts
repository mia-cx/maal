import type { RequestEvent } from '@sveltejs/kit';

import {
	assertAuthSlotCookieFits,
	authCookieOptions,
	authSlotAdapterFor,
	authSlotCookieName,
	routeSlotId
} from '$lib/server/auth-slots/index.js';

/**
 * The signed-in person, or `null`. For what stays possible while an account is being deleted, so it
 * skips the check for that, which every other route makes. It renews an expired session, because the
 * request can come weeks after the last one.
 */
export const signedInUserId = async (event: RequestEvent): Promise<string | null> => {
	const slotId = routeSlotId(event);
	const cookieName = authSlotCookieName(slotId);
	const sealedSession = event.cookies.get(cookieName);
	if (!sealedSession) return null;
	const adapter = authSlotAdapterFor(event.platform?.env);
	const current = await adapter.authenticate(sealedSession);
	if (current.authenticated) return current.user.id;
	const renewed = await adapter.refresh(sealedSession);
	if (!renewed.authenticated) return null;
	assertAuthSlotCookieFits(slotId, renewed.sealedSession);
	event.cookies.set(cookieName, renewed.sealedSession, authCookieOptions(slotId));
	return renewed.user.id;
};
