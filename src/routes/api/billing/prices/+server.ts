import { json } from '@sveltejs/kit';

import type { BillingPrice } from '$lib/domain/billing/contracts.js';
import {
	BillingConfigurationError,
	billingErrorResponse,
	createStripeClient,
	listMaalPrices,
	stripeProductId
} from '$lib/server/billing/index.js';
import type { RequestHandler } from './$types';

const CACHE_MS = 5 * 60_000;
/** The homepage waits for this answer, so a slow Stripe may only cost it a moment. */
const STRIPE_LIMITS = { timeout: 2_000, maxNetworkRetries: 0 };

/** Kept per Worker instance, so public traffic can't use up the Stripe quota that checkout needs. */
let cached: { prices: BillingPrice[]; until: number } | null = null;

/** The current public prices, for visitors who are not signed in. */
export const GET: RequestHandler = async ({ platform }) => {
	if (cached && Date.now() < cached.until) return json(cached.prices);
	const environment = platform?.env;
	try {
		const prices = await listMaalPrices(
			createStripeClient(environment),
			stripeProductId(environment),
			STRIPE_LIMITS
		);
		cached = {
			// The homepage says "per week", "per month" or "per year", so it can't show "every 2 months".
			prices: prices.filter(({ intervalCount }) => intervalCount === 1),
			until: Date.now() + CACHE_MS
		};
		return json(cached.prices);
	} catch (cause) {
		if (!(cause instanceof BillingConfigurationError))
			console.error('Failed to load public prices', cause);
		return billingErrorResponse(cause);
	}
};
