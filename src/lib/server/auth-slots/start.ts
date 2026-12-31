import type { RequestEvent } from '@sveltejs/kit';
import { createAuthSlotId } from '$lib/auth-slots';

import type { AuthSlotAdapter } from './adapter';
import { AUTH_FLOW_MARKER_VALUE, authFlowCookieName, authFlowCookieOptions } from './cookies';
import { AUTH_FLOW_LIFETIME_MS, callbackUrl, sealAuthFlow, type AuthFlow } from './flow';

/**
 * Starts a sign-in and returns the WorkOS address to send the browser to. The callback only accepts
 * someone whose browser holds the cookie this sets.
 */
export async function startAuthFlow(
	event: Pick<RequestEvent, 'cookies' | 'url'>,
	{ adapter, secret }: { adapter: Pick<AuthSlotAdapter, 'authorizationUrl'>; secret: string },
	flow: Omit<AuthFlow, 'schemaVersion' | 'nonce' | 'issuedAt' | 'expiresAt'>,
	hints: { readonly loginHint?: string; readonly invitationToken?: string } = {}
): Promise<string> {
	const nonce = createAuthSlotId();
	const issuedAt = new Date();
	const state = await sealAuthFlow(
		{
			schemaVersion: 1,
			...flow,
			nonce,
			issuedAt: issuedAt.toISOString(),
			expiresAt: new Date(issuedAt.getTime() + AUTH_FLOW_LIFETIME_MS).toISOString()
		},
		secret
	);
	event.cookies.set(authFlowCookieName(nonce), AUTH_FLOW_MARKER_VALUE, authFlowCookieOptions());
	return adapter.authorizationUrl({ redirectUri: callbackUrl(event.url.origin), state, ...hints });
}
