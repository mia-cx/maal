import { json } from '@sveltejs/kit';

import { BillingSwitchRequestSchema } from '$lib/domain/billing/contracts.js';
import {
	BillingRepository,
	billingErrorResponse,
	createStripeClient,
	readBillingRequest,
	requireBillingActor,
	stripeProductId,
	switchPlan
} from '$lib/server/billing/index.js';
import type { RequestHandler } from './$types';

export const POST: RequestHandler = async (event) => {
	try {
		const input = await readBillingRequest(event.request, BillingSwitchRequestSchema);
		const actor = await requireBillingActor(event, input.householdId);
		await switchPlan({
			stripe: createStripeClient(event.platform?.env),
			repository: new BillingRepository(event.platform!.env.DB),
			productId: stripeProductId(event.platform?.env),
			householdId: input.householdId,
			workosUserId: actor.workosUserId,
			priceId: input.priceId
		});
		return json({ switched: true });
	} catch (cause) {
		return billingErrorResponse(cause);
	}
};
