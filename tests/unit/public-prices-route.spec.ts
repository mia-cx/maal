import { afterEach, expect, it, vi } from 'vitest';

import { GET } from '../../src/routes/api/billing/prices/+server.js';

afterEach(() => vi.unstubAllGlobals());

const visit = async () => {
	const env = { STRIPE_SECRET_KEY: 'sk_test_maal', STRIPE_PRODUCT_ID: 'prod_maal' };
	const response = await GET({ platform: { env } } as unknown as Parameters<typeof GET>[0]);
	return { status: response.status, body: await response.json() };
};

it('retries after a Stripe failure, then answers visitors without asking Stripe again', async () => {
	const stripe = vi
		.fn<typeof fetch>()
		.mockRejectedValueOnce(new TypeError('network down'))
		.mockImplementation(async () =>
			Response.json({
				object: 'list',
				data: [
					{
						id: 'price_month',
						active: true,
						product: 'prod_maal',
						type: 'recurring',
						billing_scheme: 'per_unit',
						recurring: { interval: 'month', interval_count: 1, usage_type: 'licensed' },
						unit_amount: 450,
						currency: 'eur',
						lookup_key: 'maal_monthly_v1'
					}
				]
			})
		);
	vi.stubGlobal('fetch', stripe);

	expect((await visit()).status).toBe(502);
	expect(stripe).toHaveBeenCalledTimes(1);

	for (let visitor = 0; visitor < 2; visitor++) {
		expect(await visit()).toMatchObject({
			status: 200,
			body: [{ amountMinor: 450, currency: 'eur', interval: 'month' }]
		});
	}
	expect(stripe).toHaveBeenCalledTimes(2);
});
