import { json } from '@sveltejs/kit';

import {
	BillingConfigurationError,
	billingErrorResponse,
	createStripeClient,
	listMaalPrices,
	stripeProductId
} from '$lib/server/billing/index.js';
import type { RequestHandler } from './$types';

/** The current public prices, for visitors who are not signed in. */
export const GET: RequestHandler = async ({ platform }) => {
	const environment = platform?.env;
	try {
		const prices = await listMaalPrices(
			createStripeClient(environment),
			stripeProductId(environment)
		);
		// The homepage says "per week", "per month" or "per year", so it can't show "every 2 months".
		return json(prices.filter(({ intervalCount }) => intervalCount === 1));
	} catch (cause) {
		if (!(cause instanceof BillingConfigurationError))
			console.error('Failed to load public prices', cause);
		return billingErrorResponse(cause);
	}
};
