import type Stripe from 'stripe';

import { subscriptionHasStarted, subscriptionIsOpen } from '$lib/domain/billing/capability.js';
import type { WithdrawalReceipt } from '$lib/domain/billing/contracts.js';

import { isMaalSubscription } from './pricing.js';
import type { BillingRepository, DoublePayment, ReplacedPlan } from './repository.js';
import { BillingConfigurationError } from './stripe.js';
import { PROJECTED_SUBSCRIPTION } from './subscriptions.js';
import { endAndPayBack } from './withdrawal.js';

interface Comparison {
	readonly stripe: Stripe;
	readonly repository: BillingRepository;
	/** Stripe's product for the Maal plan. Without it, nothing can be called a double payment. */
	readonly productId: string | undefined;
	readonly householdId: string;
	/** As Stripe has it now. */
	readonly subscription: Stripe.Subscription;
}

/**
 * How a subscription stands to the plan D1 shows for its household:
 *
 * - `current`: it is that plan, or that plan ended, so it can take its place.
 * - `replaces`: D1 still shows a plan, but that one ended in Stripe, never got its first payment, or
 *   isn't for Maal.
 * - `double`: the household already has a plan that runs, and this is another one.
 * - `over`: it can't be the household's plan, for example because it is for another product, and
 *   nothing happens to it.
 *
 * Ending a plan that someone should keep is the worst mistake here, so `double` needs proof of all of
 * it: both run, both are for Maal, and this one never was a household's plan.
 */
export const compareWithPlan = async ({
	stripe,
	repository,
	productId,
	householdId,
	subscription
}: Comparison): Promise<
	{ is: 'current' | 'over' } | { is: 'replaces' | 'double'; plan: ReplacedPlan }
> => {
	const row = await repository.subscription(householdId);
	if (row?.stripeSubscriptionId === subscription.id) return { is: 'current' };
	if (productId && !isMaalSubscription(subscription, productId)) return { is: 'over' };
	if (!row) return { is: 'current' };
	// A plan only gives way to another one when it is over, so this is slow news about a former plan.
	if (await repository.wasPlan(subscription.id)) return { is: 'over' };
	if (!subscriptionIsOpen(row.status)) return { is: 'current' };

	const plan = { subscriptionId: row.stripeSubscriptionId, status: row.status };
	const inStripe = await stripe.subscriptions.retrieve(plan.subscriptionId, PROJECTED_SUBSCRIPTION);
	if (
		!inStripe ||
		!subscriptionIsOpen(inStripe.status) ||
		// It is about to end, so it is no reason to end this one too.
		(await repository.withdrawal(plan.subscriptionId)) ||
		(await repository.doublePayment(plan.subscriptionId))
	) {
		return { is: 'replaces', plan };
	}
	if (!subscriptionHasStarted(subscription.status)) return { is: 'over' };
	if (!productId) throw new BillingConfigurationError('STRIPE_PRODUCT_ID');
	if (subscription.metadata.householdId !== householdId) return { is: 'over' };
	const planCounts =
		subscriptionHasStarted(inStripe.status) && isMaalSubscription(inStripe, productId);
	return { is: planCounts ? 'double' : 'replaces', plan };
};

/**
 * Decides that a payment is a double one, on what Stripe and D1 say at this moment, and stores that.
 * Returns `null` when it isn't one any more, and then nothing may be taken away.
 */
export const confirmDoublePayment = async (
	input: Omit<Comparison, 'subscription'> & { subscriptionId: string; now: string }
): Promise<DoublePayment | null> => {
	const { stripe, repository, householdId, subscriptionId } = input;
	const subscription = await stripe.subscriptions.retrieve(subscriptionId, PROJECTED_SUBSCRIPTION);
	const standing = await compareWithPlan({ ...input, subscription });
	if (standing.is !== 'double') return null;
	return repository.recordDoublePayment(
		{
			subscriptionId,
			householdId,
			planSubscriptionId: standing.plan.subscriptionId,
			foundAt: input.now
		},
		subscription.metadata.workosUserId || null
	);
};

/** Ends the second plan and pays all of it back. Every step is safe to repeat. */
export const settleDoublePayment = async (input: {
	stripe: Stripe;
	repository: BillingRepository;
	payment: DoublePayment;
	now: string;
}): Promise<WithdrawalReceipt['refund']> => {
	const { stripe, repository, payment, now } = input;
	const refund = await endAndPayBack({
		stripe,
		repository,
		subscriptionId: payment.subscriptionId,
		comment: 'The household already had a plan',
		reason: 'duplicate'
	});
	await repository.finishDoublePayment({ payment, refund, settledAt: now });
	return refund;
};

/** Finishes double payments that stopped halfway, for example because Stripe was unreachable. */
export const settlePendingDoublePayments = async (input: {
	stripe: Stripe;
	repository: BillingRepository;
	now: string;
	limit?: number;
}): Promise<{ settled: number; pending: number }> => {
	let settled = 0;
	let pending = 0;
	for (const payment of await input.repository.pendingDoublePayments(input.limit)) {
		try {
			await settleDoublePayment({ ...input, payment });
			settled += 1;
		} catch {
			pending += 1;
		}
	}
	return { settled, pending };
};
