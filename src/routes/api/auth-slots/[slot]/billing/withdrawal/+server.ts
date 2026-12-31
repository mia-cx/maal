import { json, type RequestEvent } from '@sveltejs/kit';

import {
	BillingHouseholdRequestSchema,
	type PlansOutOfReach
} from '$lib/domain/billing/contracts.js';
import {
	BillingAuthorizationError,
	BillingRepository,
	billingErrorResponse,
	createStripeClient,
	readBillingRequest,
	withdrawFromPlan
} from '$lib/server/billing/index.js';
import { signedInUserId } from '$lib/server/signed-in-user.js';
import type { RequestHandler } from './$types';

/**
 * Withdrawing is a right of whoever pays. So it asks for no role or membership, and still works while
 * their account is being deleted.
 */
const requireSignedIn = async (event: RequestEvent) => {
	const database = event.platform?.env.DB;
	if (!database) throw new BillingAuthorizationError('storage_unavailable');
	const workosUserId = await signedInUserId(event);
	if (!workosUserId) throw new BillingAuthorizationError('reauth_required');
	return { workosUserId, repository: new BillingRepository(database) };
};

/** The plans they can withdraw from, of households whose plan page they can't open. */
export const GET: RequestHandler = async (event) => {
	try {
		const { workosUserId, repository } = await requireSignedIn(event);
		return json({
			plans: await repository.plansOutOfReach(workosUserId, new Date().toISOString())
		} satisfies PlansOutOfReach);
	} catch (cause) {
		return billingErrorResponse(cause);
	}
};

export const POST: RequestHandler = async (event) => {
	try {
		const { householdId } = await readBillingRequest(event.request, BillingHouseholdRequestSchema);
		return json(
			await withdrawFromPlan({
				...(await requireSignedIn(event)),
				stripe: createStripeClient(event.platform?.env),
				householdId,
				now: new Date().toISOString()
			})
		);
	} catch (cause) {
		return billingErrorResponse(cause);
	}
};
