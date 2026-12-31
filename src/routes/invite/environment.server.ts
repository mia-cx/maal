import { error, type RequestEvent } from '@sveltejs/kit';

import * as m from '$lib/paraglide/messages';
import { readAuthSlotConfig } from '$lib/server/auth-slots/index.js';
import { withinRateLimit } from '$lib/server/mcp/oauth/limits.js';
import { reportError } from '$lib/server/observability/report-error.js';
import { referralIdentityFor } from '$lib/server/referrals/identity.js';

/**
 * What the invite pages need from the Worker. Anyone can call them, so each network gets a limited
 * number of requests a minute, counted apart from the other pages that use this limit.
 */
export const inviteServices = async (event: Pick<RequestEvent, 'platform' | 'request'>) => {
	const env = event.platform?.env;
	if (!env?.DB) error(503, m.invite_unavailable());
	if (!(await withinRateLimit(env.MCP_CONNECT_RATE_LIMIT, event.request, '/invite'))) {
		error(429, m.invite_too_many_attempts());
	}
	return {
		database: env.DB,
		identity: referralIdentityFor(env),
		secret: readAuthSlotConfig(env).cookiePassword,
		now: new Date().toISOString()
	};
};

/** Keeps WorkOS's own error out of our logs, because it can repeat an email address. */
export const orUnavailable = async <A>(work: Promise<A>): Promise<A> => {
	try {
		return await work;
	} catch (cause) {
		reportError(cause);
		error(503, m.invite_unavailable());
	}
};
