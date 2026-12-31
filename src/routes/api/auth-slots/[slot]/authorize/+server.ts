import { error, redirect } from '@sveltejs/kit';
import { isAuthSlotId } from '$lib/auth-slots';
import {
	authIdentityCookieName,
	authSlotAdapterFor,
	expectedUserForFlow,
	openSlotIdentity,
	readAuthSlotConfig,
	routeSlotId,
	safeReturnTo,
	startAuthFlow,
	taggedErrorResponse,
	type AuthFlowPurpose
} from '$lib/server/auth-slots';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async (event) => {
	try {
		const slotId = routeSlotId(event);
		const purpose = parsePurpose(event.url.searchParams.get('purpose'));
		const pinResetNonce = event.url.searchParams.get('pinResetNonce');
		if (pinResetNonce !== null && !isAuthSlotId(pinResetNonce)) {
			error(400, 'This PIN reset link is invalid. Request a new one.');
		}
		const config = readAuthSlotConfig(event.platform?.env);
		const adapter = authSlotAdapterFor(event.platform?.env);
		const boundUserId = await openSlotIdentity(
			event.cookies.get(authIdentityCookieName(slotId)),
			config.cookiePassword
		);
		const loginHint = event.url.searchParams.get('loginHint');
		const authorizationUrl = await startAuthFlow(
			event,
			{ adapter, secret: config.cookiePassword },
			{
				authSlotId: slotId,
				purpose,
				expectedUserId: expectedUserForFlow(purpose, boundUserId),
				returnTo: safeReturnTo(event.url.searchParams.get('returnTo')),
				...(pinResetNonce === null ? {} : { pinResetNonce })
			},
			loginHint ? { loginHint } : {}
		);
		redirect(303, authorizationUrl, { external: true });
	} catch (cause) {
		if (cause && typeof cause === 'object' && 'status' in cause) throw cause;
		return taggedErrorResponse(cause);
	}
};

function parsePurpose(value: string | null): Exclude<AuthFlowPurpose, 'connect-agent'> {
	if (value === null || value === 'add-profile') return 'add-profile';
	if (value === 'reauthenticate') return value;
	error(400, 'This sign-in link is invalid. Sign in again.');
}
