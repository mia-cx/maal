import { error, redirect } from '@sveltejs/kit';
import { OauthException } from '@workos-inc/node';
import { assertReauthenticatedUser } from '$lib/auth-slots';
import {
	assertAuthSlotCookieFits,
	authCompletionCookieName,
	authCookieOptions,
	authFlowCookieName,
	authFlowCookieOptions,
	AUTH_FLOW_MARKER_VALUE,
	authIdentityCookieName,
	authSlotAdapterFor,
	authSlotCookieName,
	clientAddress,
	openAuthFlow,
	readAuthSlotConfig,
	sealAuthCompletion,
	sealSlotIdentity,
	taggedErrorResponse
} from '$lib/server/auth-slots';
import { rememberConnectIdentity } from '$lib/server/mcp/oauth/consent.js';
import { reportError } from '$lib/server/observability/report-error.js';
import { referralIdentityFor } from '$lib/server/referrals/identity.js';
import { recordArrival } from '$lib/server/referrals/invitations.js';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async (event) => {
	try {
		const state = event.url.searchParams.get('state');
		const code = event.url.searchParams.get('code');
		const config = readAuthSlotConfig(event.platform?.env);
		const flow = await openAuthFlow(state, config.cookiePassword);

		if (!flow || !code) error(400, 'This sign-in link is invalid or has expired. Sign in again.');

		const markerName = authFlowCookieName(flow.nonce);
		if (event.cookies.get(markerName) !== AUTH_FLOW_MARKER_VALUE) {
			error(400, 'This sign-in link is invalid or has expired. Sign in again.');
		}
		event.cookies.delete(markerName, authFlowCookieOptions());

		const adapter = authSlotAdapterFor(event.platform?.env);
		const session = await adapter.exchangeCode({
			code,
			ipAddress: clientAddress(event),
			userAgent: event.request.headers.get('user-agent') ?? undefined
		});

		if (flow.expectedUserId) {
			try {
				assertReauthenticatedUser(flow.expectedUserId, session.user.id);
			} catch (cause) {
				await adapter.revoke(session.sessionId);
				throw cause;
			}
		}

		if (flow.purpose === 'connect-agent') {
			await rememberConnectIdentity(
				event.cookies,
				{
					requestId: flow.authSlotId,
					userId: session.user.id,
					email: session.user.email,
					expiresAt: flow.expiresAt
				},
				config.cookiePassword
			);
			redirect(303, flow.returnTo);
		}

		const slotId = flow.authSlotId;
		assertAuthSlotCookieFits(slotId, session.sealedSession);
		event.cookies.set(authSlotCookieName(slotId), session.sealedSession, authCookieOptions(slotId));
		event.cookies.set(
			authIdentityCookieName(slotId),
			await sealSlotIdentity(session.user.id, config.cookiePassword),
			authCookieOptions(slotId)
		);
		event.cookies.set(
			authCompletionCookieName(slotId),
			await sealAuthCompletion(
				{ ...flow, purpose: 'reauthenticate', expectedUserId: session.user.id },
				config.cookiePassword
			),
			{ ...authCookieOptions(slotId), maxAge: 600 }
		);

		if (flow.referralId) {
			try {
				await recordArrival(
					{
						database: event.platform!.env.DB,
						identity: referralIdentityFor(event.platform?.env),
						now: new Date().toISOString()
					},
					flow.referralId,
					session.user.id
				);
			} catch (cause) {
				// They are signed in. The nightly maintenance counts them later.
				reportError(cause);
			}
		}

		const destination = new URL(flow.returnTo, event.url.origin);
		destination.searchParams.set('authSlot', slotId);
		destination.searchParams.set('authStatus', 'authenticated');
		redirect(303, `${destination.pathname}${destination.search}${destination.hash}`);
	} catch (cause) {
		// WorkOS's answer to a code that is made up, used or expired.
		if (cause instanceof OauthException && cause.error === 'invalid_grant') {
			error(400, 'This sign-in link is invalid or has expired. Sign in again.');
		}
		if (cause && typeof cause === 'object' && 'status' in cause) throw cause;
		return taggedErrorResponse(cause);
	}
};
