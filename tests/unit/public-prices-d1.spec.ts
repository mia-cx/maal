import { Miniflare } from 'miniflare';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { D1_TEST_WORKER, applyD1Migrations, readD1MigrationFiles } from './d1-test-migrations.js';

let miniflare: Miniflare;
let database: D1Database;
let stripe: ReturnType<typeof vi.fn<typeof fetch>>;

beforeEach(async () => {
	miniflare = new Miniflare(D1_TEST_WORKER);
	database = await miniflare.getD1Database('DB');
	await applyD1Migrations(database, await readD1MigrationFiles());
	stripe = vi.fn<typeof fetch>();
	vi.stubGlobal('fetch', stripe);
	vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-08-22T09:00:00.000Z') });
});

afterEach(async () => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
	await miniflare.dispose();
});

const answerWith =
	(...amounts: number[]) =>
	async () =>
		Response.json({
			object: 'list',
			data: amounts.map((amount) => ({
				id: 'price_month',
				active: true,
				product: 'prod_maal',
				type: 'recurring',
				billing_scheme: 'per_unit',
				recurring: { interval: 'month', interval_count: 1, usage_type: 'licensed' },
				unit_amount: amount,
				currency: 'eur',
				lookup_key: 'maal_monthly_v1'
			}))
		});

/** A Worker instance that just started. `visit` says what the page got, before anything after it. */
const startInstance = async () => {
	vi.resetModules();
	const { GET } = await import('../../src/routes/api/billing/prices/+server.js');
	const env = { STRIPE_SECRET_KEY: 'sk_test_maal', STRIPE_PRODUCT_ID: 'prod_maal', DB: database };
	const after: Promise<unknown>[] = [];
	const ctx = { waitUntil: (work: Promise<unknown>) => after.push(work) };
	return {
		visit: async () => {
			const response = await GET({ platform: { env, ctx } } as unknown as Parameters<
				typeof GET
			>[0]);
			if (!response.ok) return response.status;
			return ((await response.json()) as { amountMinor: number }[]).map((p) => p.amountMinor);
		},
		afterResponse: () => Promise.all(after.splice(0))
	};
};
const pass = (minutes: number) => vi.setSystemTime(Date.now() + minutes * 60_000);

test('no visitor waits for Stripe once it answered, also in a new instance while Stripe is down', async () => {
	const first = await startInstance();
	stripe.mockRejectedValueOnce(new TypeError('network down'));
	expect(await Promise.all([first.visit(), first.visit()])).toEqual([502, 502]);
	expect(await first.visit()).toBe(502);
	expect(stripe).toHaveBeenCalledTimes(1);

	pass(1);
	stripe.mockImplementationOnce(answerWith(450));
	expect(await Promise.all([first.visit(), first.visit()])).toEqual([[450], [450]]);

	pass(60 * 24);
	stripe.mockRejectedValue(new TypeError('network down'));
	const next = await startInstance();
	expect(await next.visit()).toEqual([450]);
	await next.afterResponse();
	expect(await next.visit()).toEqual([450]);
	await next.afterResponse();
	// Two before, and one refresh that failed. The next one waits a minute.
	expect(stripe).toHaveBeenCalledTimes(3);
});

test('a new price shows after a refresh, and an empty answer never replaces it', async () => {
	stripe.mockImplementationOnce(answerWith(450));
	const instance = await startInstance();
	const other = await startInstance();
	await instance.visit();
	await other.visit();
	expect(stripe).toHaveBeenCalledTimes(1);

	pass(6);
	stripe.mockImplementationOnce(answerWith(500));
	expect(await instance.visit()).toEqual([450]);
	await instance.afterResponse();
	expect(await instance.visit()).toEqual([500]);
	await other.visit();
	await other.afterResponse();
	expect(await other.visit()).toEqual([500]);
	expect(stripe).toHaveBeenCalledTimes(2);

	pass(6);
	stripe.mockImplementationOnce(answerWith());
	await instance.visit();
	await instance.afterResponse();
	expect(await instance.visit()).toEqual([500]);
	expect(await (await startInstance()).visit()).toEqual([500]);
});
