import { json, type RequestEvent } from '@sveltejs/kit';

import {
	AccountDeletionBlocked,
	AccountRestoreUnavailable,
	requestAccountDeletion,
	restoreAccount
} from '$lib/server/account-deletion/index.js';
import {
	assertAuthSlotCookieFits,
	authCookieOptions,
	authSlotAdapterFor,
	authSlotCookieName,
	routeSlotId
} from '$lib/server/auth-slots/index.js';
import { reportError } from '$lib/server/observability/report-error.js';
import type { RequestHandler } from './$types';

/**
 * The signed-in person. This route skips the pending-deletion check that every other one makes, and
 * renews an expired session, because a restore can come weeks after the last request.
 */
const signedInUserId = async (event: RequestEvent): Promise<string | null> => {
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

const answer = async (
	event: RequestEvent,
	run: (database: D1Database, workosUserId: string, now: string) => Promise<unknown>
): Promise<Response> => {
	try {
		const database = event.platform?.env.DB;
		if (!database) throw new TypeError('D1 is unavailable.');
		const workosUserId = await signedInUserId(event);
		if (!workosUserId) return json({ error: { _tag: 'ReauthRequired' } }, { status: 401 });
		return json(await run(database, workosUserId, new Date().toISOString()));
	} catch (cause) {
		if (cause instanceof AccountDeletionBlocked) {
			const { _tag, reason, households } = cause;
			return json({ error: { _tag, reason, households } }, { status: 409 });
		}
		if (cause instanceof AccountRestoreUnavailable) {
			return json({ error: { _tag: cause._tag } }, { status: 409 });
		}
		// A malformed slot ID is SvelteKit's own 404.
		if (cause && typeof cause === 'object' && 'status' in cause && 'body' in cause) throw cause;
		console.error(
			JSON.stringify({
				event: 'account_deletion_request_failed',
				error: cause instanceof Error ? cause.name : 'UnknownError'
			})
		);
		reportError(cause);
		return json({ error: { _tag: 'AccountDeletionUnavailable' } }, { status: 503 });
	}
};

export const POST: RequestHandler = (event) => answer(event, requestAccountDeletion);

export const PATCH: RequestHandler = (event) =>
	answer(event, async (database, workosUserId, now) => {
		await restoreAccount(database, workosUserId, now);
		return { restored: true };
	});
