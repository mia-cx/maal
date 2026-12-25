import { AsyncLocalStorage } from 'node:async_hooks';

import { defaultStackParser } from '@sentry/browser';
import { CloudflareClient, createTransport, Scope } from '@sentry/cloudflare';

import { reportOptions } from '$lib/error-reports.js';

/** The deploy sets these. `Env` lists only what `wrangler.jsonc` holds. */
type ReportingEnvironment = Partial<Env> & {
	readonly SENTRY_DSN?: string;
	readonly SENTRY_ENVIRONMENT?: string;
	readonly SENTRY_RELEASE?: string;
};

interface Invocation {
	readonly env: ReportingEnvironment;
	readonly ctx: Pick<ExecutionContext, 'waitUntil'>;
}

const SEND_TIMEOUT_MS = 2_000;

/**
 * The request or scheduled run being handled. It is global because the Worker holds this file twice:
 * in SvelteKit's bundle and in its own entry point.
 */
const shared = globalThis as typeof globalThis & { maalInvocation?: AsyncLocalStorage<Invocation> };
const invocations = (shared.maalInvocation ??= new AsyncLocalStorage<Invocation>());

/** Lets `reportError` work inside `run`. Without a `SENTRY_DSN`, it only runs `run`. */
export const withErrorReports = async <Result>(
	{ env, ctx }: Invocation,
	run: () => Result | Promise<Result>
): Promise<Result> => {
	if (!env.SENTRY_DSN) return run();
	return invocations.run({ env, ctx }, async () => {
		try {
			return await run();
		} catch (error) {
			reportError(error);
			throw error;
		}
	});
};

/** Sends an error to Sentry after the response, so that nobody waits for it. */
export const reportError = (error: unknown): void => {
	const invocation = invocations.getStore();
	if (!invocation) return;
	const { env, ctx } = invocation;
	// One client per error: a Worker may not finish one request's network call in another request.
	const client = new CloudflareClient({
		...reportOptions,
		integrations: [...reportOptions.integrations],
		dsn: env.SENTRY_DSN,
		environment: env.SENTRY_ENVIRONMENT,
		release: env.SENTRY_RELEASE,
		traceLifecycle: 'static',
		stackParser: defaultStackParser,
		transport: (options) =>
			createTransport(options, async ({ body }) => {
				const { status } = await fetch(options.url, {
					method: 'POST',
					headers: options.headers,
					body: body as BodyInit,
					signal: AbortSignal.timeout(SEND_TIMEOUT_MS)
				});
				return { statusCode: status };
			})
	});
	client.init();
	const scope = new Scope();
	scope.setClient(client);
	scope.captureException(error, { mechanism: { type: 'maal.worker', handled: false } });
	ctx.waitUntil(client.flush(SEND_TIMEOUT_MS));
};
