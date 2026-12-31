import type Stripe from 'stripe';

import { planPlace } from '$lib/domain/billing/plan-places.js';

import { BillingConflictError } from './errors.js';
import { requireOwnSubscription } from './plan-changes.js';
import { requireMaalPrice } from './pricing.js';
import type { BillingRepository } from './repository.js';
import { openStripeSubscriptions, trialAvailability } from './subscriptions.js';

export const createMaalCheckout = async (input: {
	stripe: Stripe;
	repository: BillingRepository;
	productId: string;
	householdId: string;
	workosUserId: string;
	email: string;
	priceId: string;
	origin: string;
	/** What the browser says needed the plan. Only a known name reaches the return address. */
	from?: string;
	idempotencyKey: string;
	/** See `BillingActor.refundsForgivenOn`. */
	refundsForgivenOn?: string | undefined;
	now: string;
}): Promise<{ url: string }> => {
	await requireMaalPrice(input.stripe, input.productId, input.priceId);
	const [existing, deletion] = await Promise.all([
		input.repository.subscription(input.householdId),
		input.repository.deletionRequest(input.householdId)
	]);
	if (deletion !== null && deletion.state !== 'recovered') {
		throw new BillingConflictError('household_deletion_pending');
	}

	// The customer goes with the account of the person it belonged to, and a late webhook can still
	// write it back. Its ID in the key keeps Stripe from answering with that same customer again.
	const customer = existing && (await input.stripe.customers.retrieve(existing.stripeCustomerId));
	const known = customer && !customer.deleted ? customer.id : null;
	// Without a payer, the customer is only there until their cancelled plan is over.
	const customerId =
		known && existing?.subscriberUserId
			? known
			: (
					await input.stripe.customers.create(
						{
							email: input.email,
							metadata: { householdId: input.householdId, workosUserId: input.workosUserId }
						},
						{
							idempotencyKey: `maal-customer:${input.householdId}${customer ? `:${customer.id}` : ''}`
						}
					)
				).id;
	// Stripe, not the projection, decides: a lapsed subscription that Stripe still retries, or a
	// completed checkout whose webhook has not landed, must be paid or cancelled, never doubled.
	for (const id of new Set([customerId, known ?? customerId])) {
		if ((await openStripeSubscriptions(input.stripe, id)).length > 0) {
			throw new BillingConflictError('already_subscribed');
		}
	}
	// Only now, because a plan that still runs is not a new one. A page that was opened before the last
	// refund can still be paid: that plan runs like any other, so nobody pays for one they don't get.
	if (await input.repository.refusesNewPlan(input)) {
		throw new BillingConflictError('refunded_twice');
	}
	// The device may not know yet that a trial is possible. This runs after the Stripe check, so a
	// paid checkout whose webhook has not landed is never sent to a second plan.
	if (
		(await trialAvailability(
			input.repository,
			input.workosUserId,
			input.householdId,
			input.refundsForgivenOn
		)) === 'available'
	) {
		throw new BillingConflictError('trial_available');
	}
	const planPage = `${input.origin}/subscribe?from=${planPlace(input.from)}`;
	const session = await input.stripe.checkout.sessions.create(
		{
			mode: 'subscription',
			allow_promotion_codes: true,
			customer: customerId,
			client_reference_id: input.householdId,
			line_items: [{ price: input.priceId, quantity: 1 }],
			metadata: { householdId: input.householdId, workosUserId: input.workosUserId },
			subscription_data: {
				metadata: { householdId: input.householdId, workosUserId: input.workosUserId }
			},
			success_url: `${planPage}&billing=checkout-success`,
			cancel_url: planPage
		},
		{ idempotencyKey: input.idempotencyKey }
	);
	if (!session.url) throw new BillingCheckoutError();
	return { url: session.url };
};

/**
 * Opens Stripe's portal for payment methods and invoices. Its settings in Stripe must leave out
 * cancelling and switching, which have Maal's own rules (`docs/operations/staging-cutover.md`).
 */
export const createMaalPortal = async (input: {
	stripe: Stripe;
	repository: BillingRepository;
	householdId: string;
	workosUserId: string;
	origin: string;
}): Promise<{ url: string }> => {
	const subscription = await requireOwnSubscription(
		input.repository,
		input.householdId,
		input.workosUserId
	);
	const portal = await input.stripe.billingPortal.sessions.create({
		customer: subscription.stripeCustomerId,
		return_url: `${input.origin}/subscribe?billing=returned`
	});
	return { url: portal.url };
};

export class BillingCheckoutError extends Error {
	readonly _tag = 'BillingCheckoutError';
	constructor() {
		super('Stripe did not return a checkout URL.');
	}
}
