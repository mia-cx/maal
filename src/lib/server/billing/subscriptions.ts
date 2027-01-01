import type Stripe from 'stripe';

import {
	graceWindowForStatus,
	projectBillingCapability,
	subscriptionIsOpen
} from '$lib/domain/billing/capability.js';
import type {
	BillingProjectionEnvelope,
	StripeSubscriptionStatus
} from '$lib/domain/billing/contracts.js';
import type { PlanGrant } from '$lib/domain/billing/grants.js';

import { effectiveGrant } from './entitlement.js';
import { BillingConflictError, TrialUnavailableError } from './errors.js';
import { listMaalPrices, readPlanPrice } from './pricing.js';
import type {
	BillingRepository,
	BillingSubscriptionRow,
	HouseholdDeletionRow,
	SubscriptionProjectionWrite
} from './repository.js';
import { deletionAllowsProjectedSubscription } from './subscription-identity.js';

const utcFromSeconds = (seconds: number): `${string}Z` =>
	new Date(seconds * 1_000).toISOString() as `${string}Z`;

/** The ID of a Stripe object, whether or not Stripe sent the whole object along. */
export const stripeId = (value: string | { id: string } | null): string | null =>
	value === null ? null : typeof value === 'string' ? value : value.id;

/** What `projectionFromStripeSubscription` needs Stripe to send along. */
export const PROJECTED_SUBSCRIPTION = {
	expand: ['items.data.price', 'schedule']
} satisfies Stripe.SubscriptionRetrieveParams;

export const effectiveStripeStatus = (
	subscription: Stripe.Subscription
): StripeSubscriptionStatus => (subscription.pause_collection ? 'paused' : subscription.status);

export const subscriptionPriceId = (subscription: Stripe.Subscription): string | null =>
	subscription.items.data[0]?.price.id ?? null;

export const subscriptionPeriodEnd = (subscription: Stripe.Subscription): string | null => {
	const end = subscription.items.data
		.map((item) => item.current_period_end)
		.sort((a, b) => b - a)[0];
	return end === undefined ? null : utcFromSeconds(end);
};

/** Maal cancels with the flag, and the Stripe portal with a date on or before the period's end. */
export const cancelsAtPeriodEnd = (subscription: Stripe.Subscription): boolean =>
	subscription.cancel_at_period_end ||
	(typeof subscription.cancel_at === 'number' &&
		subscription.items.data.some(
			({ current_period_end }) => subscription.cancel_at! <= current_period_end
		));

/** The price of the phase after the current one, in a schedule that Stripe sent along. */
const scheduledPriceId = ({ schedule }: Stripe.Subscription): string | null => {
	if (!schedule || typeof schedule === 'string' || !schedule.current_phase) return null;
	const { end_date } = schedule.current_phase;
	const next = schedule.phases.find(({ start_date }) => start_date >= end_date);
	return stripeId(next?.items[0]?.price ?? null);
};

/**
 * Projects a live Stripe subscription into the D1 row. Grace windows start at the Stripe event's
 * creation time, so webhook outages and retries never lengthen grace.
 */
export const projectionFromStripeSubscription = (input: {
	subscription: Stripe.Subscription;
	householdId: string;
	subscriberUserId: string | null;
	eventId: string;
	eventCreatedAt: string;
	existing: BillingSubscriptionRow | null;
	paidPeriodSucceeded: boolean;
	/** Subscription events report the status at event time; invoice events do not. */
	reportsStatus: boolean;
}): SubscriptionProjectionWrite => {
	const customerId = stripeId(input.subscription.customer);
	const priceId = subscriptionPriceId(input.subscription);
	const currentPeriodEnd = subscriptionPeriodEnd(input.subscription);
	if (!customerId || !priceId || !currentPeriodEnd) throw new BillingProjectionError();
	const status = effectiveStripeStatus(input.subscription);
	const sameSubscription = input.existing?.stripeSubscriptionId === input.subscription.id;
	// An interruption that began at or before the last successful payment is over, so a paid
	// event delivered before its failure event cannot anchor the new grace window.
	const priorInterruption = sameSubscription
		? (input.existing?.interruptionStartedAt ?? null)
		: null;
	const interruptionIsOver =
		// An event that reports no subscription status (an invoice) cannot restart the window;
		// it keeps the current — possibly provisional payment-time — start until a snapshot lands.
		input.reportsStatus &&
		priorInterruption !== null &&
		input.existing?.lastSuccessfulPaymentAt != null &&
		priorInterruption <= input.existing.lastSuccessfulPaymentAt;
	const grace = graceWindowForStatus(
		status,
		interruptionIsOver ? null : priorInterruption,
		input.eventCreatedAt,
		// A paid invoice for an earlier period does not end an interruption Stripe still reports.
		input.paidPeriodSucceeded && (status === 'active' || status === 'trialing')
	);
	return {
		householdId: input.householdId,
		stripeCustomerId: customerId,
		stripeSubscriptionId: input.subscription.id,
		stripePriceId: priceId,
		subscriberUserId:
			input.subscription.metadata.workosUserId ||
			input.subscriberUserId ||
			input.existing?.subscriberUserId ||
			null,
		status,
		currentPeriodEnd,
		cancelAtPeriodEnd: cancelsAtPeriodEnd(input.subscription),
		scheduledPriceId: scheduledPriceId(input.subscription),
		...grace,
		lastSuccessfulPaymentAt: input.paidPeriodSucceeded
			? input.eventCreatedAt
			: (input.existing?.lastSuccessfulPaymentAt ?? null),
		eventId: input.eventId,
		eventCreatedAt: input.eventCreatedAt
	};
};

export const loadBillingProjection = async (input: {
	repository: BillingRepository;
	stripe: Stripe;
	productId: string;
	householdId: string;
	workosUserId: string;
	/** The actor's WorkOS metadata grant; see `BillingActor.billingGrant`. */
	billingGrant: PlanGrant | undefined;
	/** See `BillingActor.refundsForgivenOn`. */
	refundsForgivenOn?: string | undefined;
	now: string;
}): Promise<BillingProjectionEnvelope> => {
	const [subscription, availability, prices] = await Promise.all([
		input.repository.subscription(input.householdId),
		input.repository.trialClaimAvailability(
			input.workosUserId,
			input.householdId,
			input.refundsForgivenOn
		),
		listMaalPrices(input.stripe, input.productId)
	]);
	let capability = projectBillingCapability(
		{
			householdId: input.householdId,
			status: subscription?.status ?? null,
			subscriberUserId: subscription?.subscriberUserId ?? null,
			stripePriceId: subscription?.stripePriceId ?? null,
			currentPeriodEnd: subscription?.currentPeriodEnd ?? null,
			cancelAtPeriodEnd: subscription?.cancelAtPeriodEnd ?? false,
			scheduledPriceId: subscription?.scheduledPriceId,
			withdrawalUntil: subscription?.withdrawalUntil,
			interruptionStartedAt: subscription?.interruptionStartedAt ?? null,
			graceUntil: subscription?.graceUntil ?? null
		},
		input.now
	);
	const deletion = await input.repository.deletionRequest(input.householdId);
	if (!deletionAllowsProjectedSubscription(deletion, subscription)) {
		capability = { ...capability, state: 'disabled', validUntil: null };
	}
	const alreadySubscribed =
		capability.state !== 'disabled' || householdHasOpenSubscription(subscription, deletion);
	const newPlanRefused = !alreadySubscribed && (await input.repository.refusesNewPlan(input));
	const paidBack =
		subscription &&
		(await input.repository.paidBackForPlan({
			householdId: input.householdId,
			workosUserId: input.workosUserId,
			planSubscriptionId: subscription.stripeSubscriptionId
		}));
	// Whoever is in a trial has to read what it costs after it, also when that price left the list.
	const runningPrice =
		subscription?.status === 'trialing' &&
		!prices.some(({ id }) => id === subscription.stripePriceId)
			? await readPlanPrice(input.stripe, subscription.stripePriceId)
			: null;
	return {
		schemaVersion: 1,
		capability,
		planGrant: effectiveGrant(input.billingGrant, deletion?.state ?? null),
		prices,
		...(runningPrice ? { runningPrice } : {}),
		trialAvailable: !alreadySubscribed && availability === 'available',
		trialUnavailableReason: alreadySubscribed
			? 'already_subscribed'
			: availability === 'available' || availability === 'refunded_twice'
				? null
				: availability,
		...(newPlanRefused ? { newPlanRefused } : {}),
		...(paidBack ? { paidBack } : {}),
		refreshedAt: input.now as `${string}Z`
	};
};

/**
 * Whether the projected subscription can still bill or be paid back to life. A household has at
 * most one such subscription; lapsed ones are resumed through the portal, never replaced.
 */
const householdHasOpenSubscription = (
	subscription: BillingSubscriptionRow | null,
	deletion: HouseholdDeletionRow | null
): boolean =>
	subscription !== null &&
	subscriptionIsOpen(subscription.status) &&
	deletionAllowsProjectedSubscription(deletion, subscription);

/** Every subscription Stripe holds for the customer that can still bill. */
export const openStripeSubscriptions = async (
	stripe: Stripe,
	customerId: string
): Promise<readonly Stripe.Subscription[]> =>
	(
		await stripe.subscriptions.list({ customer: customerId, status: 'all', limit: 100 })
	).data.filter((subscription) => subscriptionIsOpen(subscription.status));

/** Whether this person can start this household's trial now, or why not. */
export const trialAvailability = async (
	repository: BillingRepository,
	workosUserId: string,
	householdId: string,
	refundsForgivenOn?: string
): Promise<'available' | TrialUnavailableError['reason']> => {
	const [subscription, deletion] = await Promise.all([
		repository.subscription(householdId),
		repository.deletionRequest(householdId)
	]);
	if (deletion !== null && deletion.state !== 'recovered') {
		throw new BillingConflictError('household_deletion_pending');
	}
	if (householdHasOpenSubscription(subscription, deletion)) return 'already_subscribed';
	return repository.trialClaimAvailability(workosUserId, householdId, refundsForgivenOn);
};

export const assertTrialAvailable = async (
	repository: BillingRepository,
	workosUserId: string,
	householdId: string,
	refundsForgivenOn?: string
): Promise<void> => {
	const availability = await trialAvailability(
		repository,
		workosUserId,
		householdId,
		refundsForgivenOn
	);
	if (availability !== 'available') throw new TrialUnavailableError(availability);
};

export class BillingProjectionError extends Error {
	readonly _tag = 'BillingProjectionError';
	constructor() {
		super('Stripe returned an incomplete subscription projection.');
	}
}
