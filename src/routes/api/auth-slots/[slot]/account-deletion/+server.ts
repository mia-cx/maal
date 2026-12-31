import { isHttpError, json, type RequestEvent } from '@sveltejs/kit';

import {
	AccountDeletionBlocked,
	AccountRestoreUnavailable,
	requestAccountDeletion,
	restoreAccount
} from '$lib/server/account-deletion/index.js';
import { reportError } from '$lib/server/observability/report-error.js';
import { signedInUserId } from '$lib/server/signed-in-user.js';
import type { RequestHandler } from './$types';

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
		// SvelteKit answers its own errors, such as the 404 for a malformed slot ID.
		if (isHttpError(cause)) throw cause;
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
