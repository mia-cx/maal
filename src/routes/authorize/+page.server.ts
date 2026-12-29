import { error, redirect } from '@sveltejs/kit';

import * as m from '$lib/paraglide/messages';
import { startConnect } from '$lib/server/mcp/oauth/consent.js';
import { OAuthError } from '$lib/server/mcp/oauth/contracts.js';
import { withinRateLimit } from '$lib/server/mcp/oauth/limits.js';

import { connectEnvironment } from './environment.server.js';
import type { PageServerLoad } from './$types';

/** Where an MCP client sends the person to connect. Checks the client, then asks them to sign in. */
export const load: PageServerLoad = async (event) => {
	const { env, adapter, secret } = connectEnvironment(event);
	if (!(await withinRateLimit(env.MCP_CONNECT_RATE_LIMIT, event.request, '/authorize'))) {
		error(429, m.connect_too_many_attempts());
	}
	let location: string;
	try {
		location = await startConnect({
			url: event.url,
			cookies: event.cookies,
			database: env.DB,
			adapter,
			secret
		});
	} catch (cause) {
		// The page never sends the person on to an address it could not check.
		if (cause instanceof OAuthError) {
			error(400, m.connect_request_refused({ reason: cause.description }));
		}
		throw cause;
	}
	redirect(303, location, { external: true });
};
