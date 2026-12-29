import type Stripe from 'stripe';

import type { BillingRepository } from './repository.js';
import {
	cancelsAtPeriodEnd,
	effectiveStripeStatus,
	openStripeSubscriptions,
	subscriptionPeriodEnd
} from './subscriptions.js';
import { missingStripeResource } from './trial-maintenance.js';

/** A cancelled plan that still runs until the period that was paid for is over. */
export const runsOut = (subscription: Stripe.Subscription): boolean => {
	const status = effectiveStripeStatus(subscription);
	return (status === 'active' || status === 'trialing') && cancelsAtPeriodEnd(subscription);
};

/**
 * Takes someone whose account is deleted off a cancelled plan that others still use. Deleting their
 * Stripe customer would end it at once, so the customer stays without anything about them, and
 * `deleteDepartedCustomers` deletes it when the plan is over. Safe to repeat: the link in D1 goes
 * last, because an interrupted purge finds the customer through it.
 */
export const leavePlanRunning = async (input: {
	stripe: Stripe;
	repository: BillingRepository;
	customerId: string;
	subscription: Stripe.Subscription;
	householdId: string;
	now: string;
}): Promise<void> => {
	const { stripe, repository, customerId, subscription, householdId, now } = input;
	await repository.planCustomerDeletion({
		customerId,
		householdId,
		dueAt: subscriptionPeriodEnd(subscription) ?? now,
		now
	});
	await stripe.subscriptions.update(subscription.id, {
		default_payment_method: '',
		metadata: { householdId, workosUserId: '' }
	});
	const cards = await stripe.customers.listPaymentMethods(customerId, { limit: 100 });
	for (const { id } of cards.data) await stripe.paymentMethods.detach(id);
	await stripe.customers.update(customerId, {
		email: '',
		name: '',
		phone: '',
		description: '',
		address: '',
		shipping: '',
		metadata: { householdId: '', workosUserId: '' }
	});
	await repository.clearPayer(customerId);
};

/** Deletes the customers that `leavePlanRunning` kept, once Stripe ended their plan. */
export const deleteDepartedCustomers = async (input: {
	stripe: Stripe;
	repository: BillingRepository;
	now: string;
	limit?: number;
}): Promise<{ deleted: number; pending: number }> => {
	const { stripe, repository, now } = input;
	let deleted = 0;
	let pending = 0;
	for (const customerId of await repository.dueCustomerDeletions(now, input.limit)) {
		try {
			if ((await openStripeSubscriptions(stripe, customerId)).length > 0) {
				pending += 1;
				continue;
			}
			await stripe.customers.del(customerId);
		} catch (cause) {
			if (!missingStripeResource(cause)) {
				pending += 1;
				continue;
			}
		}
		await repository.finishCustomerDeletion(customerId, now);
		deleted += 1;
	}
	return { deleted, pending };
};
