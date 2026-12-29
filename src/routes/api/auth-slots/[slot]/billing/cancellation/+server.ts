import { json } from '@sveltejs/kit';

import { BillingCancellationRequestSchema } from '$lib/domain/billing/contracts.js';
import {
	BillingRepository,
	billingErrorResponse,
	createStripeClient,
	readBillingRequest,
	requireBillingActor,
	setPlanCancellation
} from '$lib/server/billing/index.js';
import type { RequestHandler } from './$types';

export const POST: RequestHandler = async (event) => {
	try {
		const input = await readBillingRequest(event.request, BillingCancellationRequestSchema);
		const actor = await requireBillingActor(event, input.householdId);
		await setPlanCancellation({
			stripe: createStripeClient(event.platform?.env),
			repository: new BillingRepository(event.platform!.env.DB),
			householdId: input.householdId,
			workosUserId: actor.workosUserId,
			cancel: input.cancel
		});
		return json({ cancelled: input.cancel });
	} catch (cause) {
		return billingErrorResponse(cause);
	}
};
