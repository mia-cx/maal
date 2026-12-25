import { DrizzleQueryError } from 'drizzle-orm/errors';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { reportError, withErrorReports } from '$lib/server/observability/report-error.js';

vi.mock('$app/state', () => ({ page: { route: { id: '/invite/[token]' } } }));

const DSN = 'https://key@sentry.example/1';
const personal = /mia@example\.com|peanut|secret-token|203\.0\.113|cookie/i;

const send = vi.fn<typeof fetch>(async () => new Response('{}'));

beforeEach(() => {
	vi.stubGlobal('fetch', send);
	vi.stubGlobal('window', new EventTarget());
	vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
	vi.unstubAllEnvs();
	vi.restoreAllMocks();
	vi.resetModules();
	send.mockClear();
});

/** An error whose message, fields and stack all hold personal data around one line of our code. */
const failedQuery = (ownFrame: string) => {
	const cause = new Error('UNIQUE constraint failed for mia@example.com');
	cause.stack = `Error: ${cause.message}\n    at ${ownFrame}`;
	const error = new DrizzleQueryError(
		'insert into avoided_foods values (?, ?)',
		['peanut', 'mia@example.com'],
		cause
	);
	error.stack = [
		`Error: ${error.message}`,
		`    at ${ownFrame}`,
		'    at onload (https://maal.is/invite/secret-token?email=mia@example.com:1:1)',
		'    at read (chrome-extension://peanut/content.js:1:1)'
	].join('\n');
	return error;
};

const sentText = () => String(send.mock.calls[0]?.[1]?.body);
const sentEvent = () => JSON.parse(sentText().split('\n')[2]!) as Record<string, unknown>;

/** Everything Sentry gets for `failedQuery`: the error and its cause, each with one line of our code. */
const cleaned = (filename: string) => {
	const error = {
		type: 'Error',
		mechanism: { type: expect.any(String), handled: expect.any(Boolean) },
		stacktrace: { frames: [{ filename, function: 'save', lineno: 12, colno: 34, in_app: true }] }
	};
	return {
		event_id: expect.any(String),
		timestamp: expect.any(Number),
		platform: 'javascript',
		level: 'error',
		environment: 'staging',
		release: 'abc123',
		sdk: expect.any(Object),
		// An empty place stops Sentry from looking up the city of the sender's IP address.
		user: { geo: {} },
		exception: { values: [error, error] }
	};
};

describe('errors in the Worker', () => {
	const handle = async (env: Record<string, string>, run = withErrorReports) => {
		const waiting: Promise<unknown>[] = [];
		const answer = run({ env, ctx: { waitUntil: (promise) => void waiting.push(promise) } }, () => {
			throw failedQuery('save (file:///srv/peanut/worker.js:12:34)');
		});
		await expect(answer).rejects.toThrow(DrizzleQueryError);
		await Promise.all(waiting);
	};

	it('sends where an error happened and nothing about the person', async () => {
		await handle({ SENTRY_DSN: DSN, SENTRY_ENVIRONMENT: 'staging', SENTRY_RELEASE: 'abc123' });

		expect(send).toHaveBeenCalledOnce();
		expect(sentText()).not.toMatch(personal);
		expect(sentEvent()).toEqual(cleaned('app:///worker.js'));
	});

	it('sends nothing without a DSN', async () => {
		await handle({});
		reportError(new Error('outside a request'));
		expect(send).not.toHaveBeenCalled();
	});

	it('sends at most 5 errors an hour, counted over both copies of the file in the Worker', async () => {
		const copy = await import('$lib/server/observability/report-error.js');
		expect(copy.withErrorReports).not.toBe(withErrorReports);
		const hour = 3_600_000;
		const start = Date.now() + 2 * hour;
		vi.useFakeTimers({ toFake: ['Date'], now: start });

		for (let attempt = 0; attempt < 4; attempt += 1) {
			await handle({ SENTRY_DSN: DSN });
			await handle({ SENTRY_DSN: DSN }, copy.withErrorReports);
		}
		expect(send).toHaveBeenCalledTimes(5);

		vi.setSystemTime(start + hour);
		await handle({ SENTRY_DSN: DSN });
		expect(send).toHaveBeenCalledTimes(6);
	});

	it('answers as usual when Sentry is unreachable', async () => {
		send.mockRejectedValueOnce(new TypeError('Network connection lost.'));
		await expect(handle({ SENTRY_DSN: DSN })).resolves.toBeUndefined();
	});
});

describe('errors in the browser', () => {
	const fail = async () => {
		await import('../../src/hooks.client.js');
		const error = failedQuery('save (https://maal.is/_app/immutable/chunks/a1.js:12:34)');
		window.dispatchEvent(Object.assign(new Event('error'), { error }));
	};

	it('sends where an error happened and nothing about the person', async () => {
		vi.stubEnv('VITE_SENTRY_DSN', DSN);
		vi.stubEnv('VITE_SENTRY_ENVIRONMENT', 'staging');
		vi.stubEnv('VITE_SENTRY_RELEASE', 'abc123');
		await fail();

		await vi.waitFor(() => expect(send).toHaveBeenCalledOnce());
		expect(sentText()).not.toMatch(personal);
		expect(sentEvent()).toEqual({
			...cleaned('app:///_app/immutable/chunks/a1.js'),
			sdk: expect.objectContaining({ settings: { infer_ip: 'never' } }),
			transaction: '/invite/[token]'
		});
	});

	it('sends nothing without a DSN', async () => {
		await fail();
		await import('$lib/client/report-error.js');
		expect(send).not.toHaveBeenCalled();
	});
});
