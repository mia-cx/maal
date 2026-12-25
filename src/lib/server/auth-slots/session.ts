import type { RequestEvent } from '@sveltejs/kit';
import type { AuthSlotId } from '$lib/auth-slots';
import type { AuthenticatedSlot, AuthSlotAdapter, UnauthenticatedSlot } from './adapter';
import { authSlotAdapterFor } from './config';
import { assertAuthSlotCookieFits, authCookieOptions, authSlotCookieName } from './cookies';

/**
 * Renews a session whose access token expired and stores its new cookie. A refused renewal keeps the
 * cookie, because another request may have just replaced it.
 */
export async function renewSelectedSession(
	event: Pick<RequestEvent, 'cookies'>,
	slotId: AuthSlotId,
	adapter: AuthSlotAdapter,
	sealedSession: string
): Promise<AuthenticatedSlot | UnauthenticatedSlot> {
	const renewed = await adapter.refresh(sealedSession);
	if (!renewed.authenticated) return renewed;
	assertAuthSlotCookieFits(slotId, renewed.sealedSession);
	event.cookies.set(authSlotCookieName(slotId), renewed.sealedSession, authCookieOptions(slotId));
	// Only the new access token carries the person's feature flags; the renewal result leaves them out.
	return adapter.authenticate(renewed.sealedSession);
}

export async function revokeSelectedSession(
	event: Pick<RequestEvent, 'cookies' | 'platform'>,
	slotId: AuthSlotId
) {
	const cookieName = authSlotCookieName(slotId);
	const sealedSession = event.cookies.get(cookieName);
	if (!sealedSession) return;

	const adapter = authSlotAdapterFor(event.platform?.env);
	let result = await adapter.authenticate(sealedSession);
	if (!result.authenticated) {
		const refreshed = await adapter.refresh(sealedSession);
		if (!refreshed.authenticated) {
			event.cookies.delete(cookieName, authCookieOptions(slotId));
			return;
		}
		result = refreshed;
	}

	await adapter.revoke(result.sessionId);
	event.cookies.delete(cookieName, authCookieOptions(slotId));
}
