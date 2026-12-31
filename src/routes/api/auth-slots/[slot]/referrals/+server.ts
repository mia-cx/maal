import { isHttpError, type RequestEvent } from '@sveltejs/kit';

import { reportError } from '$lib/server/observability/report-error.js';
import { referralIdentityFor } from '$lib/server/referrals/identity.js';
import { referralSummary, replaceReferralLink } from '$lib/server/referrals/links.js';
import { authenticateSyncSlot } from '$lib/server/sync/auth.js';
import { ServerSyncUnauthenticated } from '$lib/server/sync/errors.js';
import type { RequestHandler } from './$types';

const noStore = { 'cache-control': 'private, no-store' };

const answer = async (
	event: RequestEvent,
	change?: (database: D1Database, workosUserId: string) => Promise<void>
): Promise<Response> => {
	try {
		const environment = event.platform?.env;
		if (!environment?.DB) throw new TypeError('D1 is unavailable.');
		const { workosUserId } = await authenticateSyncSlot(event);
		await change?.(environment.DB, workosUserId);
		return Response.json(
			await referralSummary(environment.DB, referralIdentityFor(environment), workosUserId),
			{ headers: noStore }
		);
	} catch (cause) {
		// SvelteKit answers its own errors, such as the 404 for a malformed slot ID.
		if (isHttpError(cause)) throw cause;
		if (cause instanceof ServerSyncUnauthenticated) {
			return Response.json({ error: cause.code }, { status: 401, headers: noStore });
		}
		reportError(cause);
		return Response.json({ error: 'referrals_unavailable' }, { status: 503, headers: noStore });
	}
};

/** The person's own invite link and who used it. */
export const GET: RequestHandler = (event) => answer(event);

/** Ends their link and gives them a new one. */
export const POST: RequestHandler = (event) => answer(event, replaceReferralLink);
