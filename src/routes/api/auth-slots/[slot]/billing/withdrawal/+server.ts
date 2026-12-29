import { json } from '@sveltejs/kit';

import { BillingHouseholdRequestSchema } from '$lib/domain/billing/contracts.js';
import {
	BillingRepository,
	billingErrorResponse,
	createStripeClient,
	readBillingRequest,
	requireBillingActor,
	withdrawFromPlan
} from '$lib/server/billing/index.js';
import type { RequestHandler } from './$types';

export const POST: RequestHandler = async (event) => {
	try {
		const input = await readBillingRequest(event.request, BillingHouseholdRequestSchema);
		const actor = await requireBillingActor(event, input.householdId);
		return json(
			await withdrawFromPlan({
				stripe: createStripeClient(event.platform?.env),
				repository: new BillingRepository(event.platform!.env.DB),
				householdId: input.householdId,
				workosUserId: actor.workosUserId,
				now: new Date().toISOString()
			})
		);
	} catch (cause) {
		return billingErrorResponse(cause);
	}
};
