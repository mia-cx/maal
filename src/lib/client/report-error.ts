import { BrowserClient, defaultStackParser, makeFetchTransport, Scope } from '@sentry/browser';

import { page } from '$app/state';
import { reportOptions } from '$lib/error-reports.js';

const client = new BrowserClient({
	...reportOptions,
	dsn: import.meta.env.VITE_SENTRY_DSN,
	environment: import.meta.env.VITE_SENTRY_ENVIRONMENT,
	release: import.meta.env.VITE_SENTRY_RELEASE,
	stackParser: defaultStackParser,
	transport: makeFetchTransport
});
client.init();

/** An error that repeats, such as one in a timer, stops being sent after this many. */
let reportsLeft = 20;

/**
 * Sends an error to Sentry, or drops it when the device is offline. `hooks.client.ts` loads this
 * file when the first error happens, so no page waits for it. The service worker does store it with
 * the rest of the app, in the background.
 */
export const reportError = (error: unknown): void => {
	if (reportsLeft === 0) return;
	reportsLeft -= 1;
	const scope = new Scope();
	scope.setClient(client);
	// The route's pattern, such as /invite/[token]: never the address, which holds the token itself.
	if (page.route.id) scope.setTransactionName(page.route.id);
	scope.captureException(error, { mechanism: { type: 'maal.browser', handled: false } });
};
