import type { BillingPrice } from '$lib/domain/billing/contracts.js';
import { listMaalPrices } from '$lib/server/billing/pricing.js';
import {
	BillingConfigurationError,
	createStripeClient,
	stripeProductId
} from '$lib/server/billing/stripe.js';
import type { PageServerLoad } from './$types';

/** The household prices from Stripe. The page still works without them. */
export const load: PageServerLoad = async ({ platform }): Promise<{ pricing: BillingPrice[] }> => {
	const environment = platform?.env;
	try {
		return {
			pricing: await listMaalPrices(createStripeClient(environment), stripeProductId(environment))
		};
	} catch (cause) {
		if (!(cause instanceof BillingConfigurationError))
			console.error('Failed to load landing pricing', cause);
		return { pricing: [] };
	}
};
