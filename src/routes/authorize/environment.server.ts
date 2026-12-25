import { error, type RequestEvent } from '@sveltejs/kit';

import * as m from '$lib/paraglide/messages';
import { authSlotAdapterFor, readAuthSlotConfig } from '$lib/server/auth-slots/index.js';

/** What both connect pages need, plus the headers that keep other sites from framing them. */
export const connectEnvironment = (
	event: Pick<RequestEvent, 'platform' | 'setHeaders'>
): { env: Env; adapter: ReturnType<typeof authSlotAdapterFor>; secret: string } => {
	event.setHeaders({
		'cache-control': 'no-store',
		'content-security-policy': "frame-ancestors 'none'",
		'x-frame-options': 'DENY',
		'referrer-policy': 'same-origin'
	});
	const env = event.platform?.env;
	if (!env?.DB) error(503, m.connect_unavailable());
	return {
		env,
		adapter: authSlotAdapterFor(env),
		secret: readAuthSlotConfig(env).cookiePassword
	};
};
