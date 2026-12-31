import type Stripe from 'stripe';

import { subscriptionHasStarted, subscriptionIsOpen } from '$lib/domain/billing/capability.js';
import type { WithdrawalReceipt } from '$lib/domain/billing/contracts.js';

import type { BillingRepository, DoublePayment } from './repository.js';
import { endAndPayBack } from './withdrawal.js';

/**
 * How a subscription that Stripe has now stands to the plan D1 shows for its household:
 *
 * - `current`: it is that plan, or there is no plan that still counts, so it can become it.
 * - `replaces`: D1 still shows a plan, but Stripe ended that one or it never got a first payment.
 * - `double`: the household already has a plan that runs, and this is another one.
 * - `over`: it ended or never started, while the household has another plan.
 *
 * Only Stripe's answer of this moment makes a payment a double one. When in doubt it isn't, because
 * taking away someone's only plan is worse than a plan too many.
 */
export const compareWithPlan = async (
	stripe: Stripe,
	repository: BillingRepository,
	householdId: string,
	{ id, status }: Stripe.Subscription
): Promise<
	{ is: 'current' | 'over' } | { is: 'replaces' | 'double'; planSubscriptionId: string }
> => {
	const plan = await repository.subscription(householdId);
	if (!plan || plan.stripeSubscriptionId === id || !subscriptionIsOpen(plan.status)) {
		return { is: 'current' };
	}
	const planSubscriptionId = plan.stripeSubscriptionId;
	const inStripe = await stripe.subscriptions.retrieve(planSubscriptionId);
	if (
		!inStripe ||
		!subscriptionIsOpen(inStripe.status) ||
		// It is about to end, so it is no reason to end this one too.
		(await repository.doublePayment(planSubscriptionId))
	) {
		return { is: 'replaces', planSubscriptionId };
	}
	if (!subscriptionHasStarted(status)) return { is: 'over' };
	return {
		is: subscriptionHasStarted(inStripe.status) ? 'double' : 'replaces',
		planSubscriptionId
	};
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
