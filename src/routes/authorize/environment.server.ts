import { error, type RequestEvent } from '@sveltejs/kit';

import * as m from '$lib/paraglide/messages';
import { authSlotAdapterFor, readAuthSlotConfig } from '$lib/server/auth-slots/index.js';

/** What both connect pages need from the Worker. */
export const connectEnvironment = (
	event: Pick<RequestEvent, 'platform'>
): { env: Env; adapter: ReturnType<typeof authSlotAdapterFor>; secret: string } => {
	const env = event.platform?.env;
	if (!env?.DB) error(503, m.connect_unavailable());
	return {
		env,
		adapter: authSlotAdapterFor(env),
		secret: readAuthSlotConfig(env).cookiePassword
	};
};
