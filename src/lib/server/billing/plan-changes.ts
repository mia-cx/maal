import type Stripe from 'stripe';

import { subscriptionIsOpen } from '$lib/domain/billing/capability.js';

import { BillingConflictError } from './errors.js';
import { requireMaalPrice } from './pricing.js';
import type { BillingRepository, BillingSubscriptionRow } from './repository.js';
import {
	cancelsAtPeriodEnd,
	effectiveStripeStatus,
	PROJECTED_SUBSCRIPTION,
	projectionFromStripeSubscription,
	stripeId
} from './subscriptions.js';

/** The household's subscription, for the one person who pays for it. */
export const requireOwnSubscription = async (
	repository: BillingRepository,
	householdId: string,
	workosUserId: string
): Promise<BillingSubscriptionRow> => {
	const subscription = await repository.subscription(householdId);
	if (!subscription) throw new BillingConflictError('customer_missing');
	if (subscription.subscriberUserId !== workosUserId) {
		throw new BillingConflictError('billing_owner_required');
	}
	return subscription;
};

/**
 * Stores what Stripe says now, right after Maal changed it, so nobody waits for the webhook. An event
 * from before the change can't undo this: D1 keeps the newest event, and in the same second the one
 * that came in last. Stripe's own events have whole seconds, so this has too.
 */
export const projectLiveSubscription = async (
	stripe: Stripe,
	repository: BillingRepository,
	subscriptionId: string
): Promise<void> => {
	const subscription = await stripe.subscriptions.retrieve(subscriptionId, PROJECTED_SUBSCRIPTION);
	const existing = await repository.subscriptionByStripeId(subscriptionId);
	if (!existing) return;
	const readAt = new Date();
	await repository.commitLiveSubscription(
		projectionFromStripeSubscription({
			subscription,
			householdId: existing.householdId,
			subscriberUserId: existing.subscriberUserId,
			eventId: `live:${crypto.randomUUID()}`,
			eventCreatedAt: new Date(Math.floor(readAt.getTime() / 1_000) * 1_000).toISOString(),
			existing,
			paidPeriodSucceeded: false,
			reportsStatus: true
		}),
		readAt.toISOString()
	);
};

/** Drops a planned switch. Stripe refuses to change a cancellation while a schedule is attached. */
const releaseSchedule = async (
	stripe: Stripe,
	{ schedule }: Stripe.Subscription
): Promise<void> => {
	if (schedule) await stripe.subscriptionSchedules.release(stripeId(schedule)!);
};

/** Ends a subscription at once, without a credit or a last invoice. Safe to repeat. */
export const endSubscriptionNow = async (
	stripe: Stripe,
	subscriptionId: string,
	comment: string
): Promise<Stripe.Subscription> => {
	const subscription = await stripe.subscriptions.retrieve(subscriptionId);
	if (!subscriptionIsOpen(subscription.status)) return subscription;
	try {
		await releaseSchedule(stripe, subscription);
		return await stripe.subscriptions.cancel(subscriptionId, {
			invoice_now: false,
			prorate: false,
			cancellation_details: { comment }
		});
	} catch (cause) {
		// A request at the same moment may have ended it first.
		const current = await stripe.subscriptions.retrieve(subscriptionId);
		if (subscriptionIsOpen(current.status)) throw cause;
		return current;
	}
};

interface PlanChange {
	readonly stripe: Stripe;
	readonly repository: BillingRepository;
	readonly householdId: string;
	readonly workosUserId: string;
}

/**
 * Changes how often a household pays. In a trial it counts at once, and the trial ends when it always
 * did. After it, the new price starts when the paid period ends. Choosing the plan that runs now
 * undoes a planned switch.
 */
export const switchPlan = async ({
	stripe,
	repository,
	householdId,
	workosUserId,
	productId,
	priceId
}: PlanChange & { readonly productId: string; readonly priceId: string }): Promise<void> => {
	const { stripeSubscriptionId } = await requireOwnSubscription(
		repository,
		householdId,
		workosUserId
	);
	const price = await requireMaalPrice(stripe, productId, priceId);
	const subscription = await stripe.subscriptions.retrieve(
		stripeSubscriptionId,
		PROJECTED_SUBSCRIPTION
	);
	const status = effectiveStripeStatus(subscription);
	const item = subscription.items.data[0];
	if (!item || (status !== 'active' && status !== 'trialing')) {
		throw new BillingConflictError('plan_not_running');
	}
	if (cancelsAtPeriodEnd(subscription)) throw new BillingConflictError('plan_cancelled');

	if (item.price.id === price.id) {
		await releaseSchedule(stripe, subscription);
	} else if (status === 'trialing' && subscription.trial_end) {
		await stripe.subscriptions.update(subscription.id, {
			items: [{ id: item.id, price: price.id }],
			// Another interval can move the billing date. Naming the same end keeps both where they are.
			trial_end: subscription.trial_end,
			proration_behavior: 'none'
		});
	} else {
		await scheduleSwitch(stripe, subscription, item, price);
	}
	await projectLiveSubscription(stripe, repository, subscription.id);
};

/**
 * Plans another price for the end of the paid period. A switch that was planned before is replaced in
 * one call, so when Stripe refuses, that one still stands, as Maal shows.
 */
const scheduleSwitch = async (
	stripe: Stripe,
	subscription: Stripe.Subscription,
	item: Stripe.SubscriptionItem,
	price: Stripe.Price
): Promise<void> => {
	const { interval, interval_count } = price.recurring!;
	// Stripe drops what an update leaves out, so a discount is named in both phases.
	const discounts = subscription.discounts.map((discount) => ({ discount: stripeId(discount)! }));
	const planned = subscription.schedule as Stripe.SubscriptionSchedule | null;
	const schedule =
		planned ?? (await stripe.subscriptionSchedules.create({ from_subscription: subscription.id }));
	await stripe.subscriptionSchedules.update(schedule.id, {
		end_behavior: 'release',
		proration_behavior: 'none',
		phases: [
			{
				items: [{ price: item.price.id, quantity: 1 }],
				start_date: schedule.current_phase!.start_date,
				end_date: item.current_period_end,
				proration_behavior: 'none',
				discounts
			},
			{
				items: [{ price: price.id, quantity: 1 }],
				duration: { interval, interval_count },
				// Flexible billing keeps the old billing date otherwise, which cuts the first period short.
				billing_cycle_anchor: 'phase_start',
				proration_behavior: 'none',
				discounts
			}
		]
	});
};

/**
 * Cancels the plan at the end of the paid period, or takes that back. Cancelling drops a planned
 * switch for good. A plan whose payment failed has no paid period left, so it ends at once.
 */
export const setPlanCancellation = async ({
	stripe,
	repository,
	householdId,
	workosUserId,
	cancel
}: PlanChange & { readonly cancel: boolean }): Promise<void> => {
	const { stripeSubscriptionId } = await requireOwnSubscription(
		repository,
		householdId,
		workosUserId
	);
	const subscription = await stripe.subscriptions.retrieve(stripeSubscriptionId);
	const status = effectiveStripeStatus(subscription);
	if (!subscriptionIsOpen(status)) throw new BillingConflictError('plan_not_running');

	if (cancel && status !== 'active' && status !== 'trialing') {
		await endSubscriptionNow(stripe, subscription.id, 'Cancelled while a payment was due');
	} else if (cancel !== cancelsAtPeriodEnd(subscription)) {
		await releaseSchedule(stripe, subscription);
		await stripe.subscriptions.update(
			subscription.id,
			// The Stripe portal cancels with a date instead, which has to be cleared as one.
			!cancel && !subscription.cancel_at_period_end
				? { cancel_at: '', proration_behavior: 'none' }
				: { cancel_at_period_end: cancel }
		);
	}
	await projectLiveSubscription(stripe, repository, subscription.id);
};
