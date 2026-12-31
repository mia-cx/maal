import { json } from '@sveltejs/kit';

import {
	BillingRepository,
	BillingRequestError,
	billingErrorResponse,
	createStripeClient,
	loadBillingProjection,
	requireBillingActor,
	stripeProductId
} from '$lib/server/billing/index.js';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async (event) => {
	try {
		const householdId = event.url.searchParams.get('householdId');
		if (!householdId) throw new BillingRequestError();
		const actor = await requireBillingActor(event, householdId, null);
		const repository = new BillingRepository(event.platform!.env.DB);
		return json(
			await loadBillingProjection({
				repository,
				stripe: createStripeClient(event.platform?.env),
				productId: stripeProductId(event.platform?.env),
				householdId,
				workosUserId: actor.workosUserId,
				billingGrant: actor.billingGrant,
				refundsForgivenOn: actor.refundsForgivenOn,
				now: new Date().toISOString()
			})
		);
	} catch (cause) {
		return billingErrorResponse(cause);
	}
};
