import Stripe from 'stripe';

import { subscriptionHasStarted, subscriptionIsOpen } from '$lib/domain/billing/capability.js';
import type { StripeSubscriptionStatus } from '$lib/domain/billing/contracts.js';
import { reportError } from '$lib/server/observability/report-error.js';

import { compareWithPlan, confirmDoublePayment, settleDoublePayment } from './double-payment.js';
import { isMaalSubscription } from './pricing.js';
import type { BillingRepository, DoublePayment, HouseholdDeletionRow } from './repository.js';
import { BillingConfigurationError } from './stripe.js';
import {
	effectiveStripeStatus,
	PROJECTED_SUBSCRIPTION,
	projectionFromStripeSubscription,
	stripeId
} from './subscriptions.js';
import {
	endPlanForDeletion,
	readWithdrawalDeadline,
	RefundFailedError,
	settleWithdrawal
} from './withdrawal.js';

const utcFromSeconds = (seconds: number): `${string}Z` =>
	new Date(seconds * 1_000).toISOString() as `${string}Z`;

const subscriptionForEvent = async (
	stripe: Stripe,
	event: Stripe.Event
): Promise<Stripe.Subscription | null> => {
	const object = event.data.object;
	const id =
		object.object === 'subscription'
			? object.id
			: object.object === 'checkout.session'
				? stripeId(object.subscription)
				: object.object === 'invoice'
					? stripeId(object.parent?.subscription_details?.subscription ?? null)
					: null;
	return id ? stripe.subscriptions.retrieve(id, PROJECTED_SUBSCRIPTION) : null;
};

/**
 * The subscription status the event itself reported. Stripe delivers the subscription as it was
 * when the event was created, which can differ from the live status we retrieve for the
 * projection — recording the reported status keeps the interruption reconstruction honest.
 */
const statusReportedByEvent = (event: Stripe.Event): StripeSubscriptionStatus | null => {
	const object = event.data.object;
	if (event.type.startsWith('customer.subscription.') && object.object === 'subscription') {
		return effectiveStripeStatus(object as Stripe.Subscription);
	}
	// Invoice outcomes do not establish the subscription's status at the event time.
	return null;
};

/**
 * Whether a checkout completed while its household was deleted. Nobody could use that plan, so it ends
 * and the money goes back, also when its webhook comes after a recovery. A plan from after the
 * recovery stays, and the one that the deletion knew was ended by the deletion.
 */
const belongsToDeletion = (
	{ id, created }: Stripe.Subscription,
	deletion: HouseholdDeletionRow
): boolean => {
	if (id === deletion.stripeCancellationId) return false;
	if (deletion.state !== 'recovered') return true;
	// Stripe counts in whole seconds. A recovery is the last change to its row.
	const requested = Math.floor(Date.parse(deletion.requestedAt) / 1_000);
	return created >= requested && created <= Date.parse(deletion.updatedAt) / 1_000;
};

const supportedEventTypes = new Set([
	'checkout.session.completed',
	'customer.subscription.created',
	'customer.subscription.updated',
	'customer.subscription.deleted',
	'invoice.paid',
	'invoice.payment_succeeded',
	'invoice.payment_failed',
	'refund.failed'
]);

/** How often one event tries to give a subscription its place, before Stripe has to send it again. */
const MAX_PLACE_ATTEMPTS = 3;

export const processStripeWebhook = async (input: {
	stripe: Stripe;
	repository: BillingRepository;
	/** Stripe's product for the Maal plan. Without it, no subscription is ended. */
	productId?: string | undefined;
	event: Stripe.Event;
	receivedAt: string;
}): Promise<'processed' | 'duplicate' | 'ignored'> => {
	const acquired = await input.repository.beginStripeEvent({
		id: input.event.id,
		type: input.event.type,
		receivedAt: input.receivedAt
	});
	if (acquired === 'duplicate') return 'duplicate';
	try {
		if (!supportedEventTypes.has(input.event.type)) {
			await input.repository.finishStripeEventWithoutProjection(input.event.id, input.receivedAt);
			return 'ignored';
		}
		if (input.event.type === 'refund.failed') {
			// Trying again would fail the same way, so a person has to pay it out.
			reportError(new RefundFailedError());
			await input.repository.finishStripeEventWithoutProjection(input.event.id, input.receivedAt);
			return 'processed';
		}
		const subscription = await subscriptionForEvent(input.stripe, input.event);
		if (!subscription) {
			await input.repository.finishStripeEventWithoutProjection(input.event.id, input.receivedAt);
			return 'ignored';
		}
		const payBack = async (payment: DoublePayment): Promise<'processed'> => {
			await settleDoublePayment({
				stripe: input.stripe,
				repository: input.repository,
				payment,
				now: input.receivedAt
			});
			await input.repository.finishStripeEventWithoutProjection(input.event.id, input.receivedAt, {
				householdId: payment.householdId,
				stripeSubscriptionId: subscription.id,
				stripeCreatedAt: utcFromSeconds(input.event.created),
				eventStatus: statusReportedByEvent(input.event)
			});
			return 'processed';
		};
		const paidPeriodSucceeded =
			input.event.type === 'invoice.paid' || input.event.type === 'invoice.payment_succeeded';
		// A payment that was still on its way when someone withdrew goes back too, whatever became
		// of the household.
		const withdrawal = paidPeriodSucceeded
			? await input.repository.withdrawal(subscription.id)
			: null;
		if (withdrawal) {
			await settleWithdrawal({
				stripe: input.stripe,
				repository: input.repository,
				withdrawal,
				now: input.receivedAt
			});
		}
		// A second payment that was found before. Whatever Stripe says about it since, it stays ended and
		// paid back, also when this event brings its money, and it never becomes the household's plan.
		const doublePayment = await input.repository.doublePayment(subscription.id);
		if (doublePayment) return await payBack(doublePayment);
		const existing = await input.repository.subscriptionByStripeId(subscription.id);
		const householdId = subscription.metadata.householdId || existing?.householdId;
		if (!householdId) {
			await input.repository.finishStripeEventWithoutProjection(input.event.id, input.receivedAt);
			return 'ignored';
		}
		// Even when the event does not project, the interruption recompute reads its recorded row.
		const eventDetail = {
			householdId,
			stripeSubscriptionId: subscription.id,
			stripeCreatedAt: utcFromSeconds(input.event.created),
			eventStatus: statusReportedByEvent(input.event)
		};
		const deletion = await input.repository.deletionRequest(householdId);
		const strayPlan = deletion !== null && belongsToDeletion(subscription, deletion);
		if (strayPlan && subscriptionIsOpen(subscription.status)) {
			if (!input.productId) throw new BillingConfigurationError('STRIPE_PRODUCT_ID');
			// Read again, because a plan that ended before the household did is none of its business.
			const latest = await input.stripe.subscriptions.retrieve(
				subscription.id,
				PROJECTED_SUBSCRIPTION
			);
			if (subscriptionIsOpen(latest.status) && isMaalSubscription(latest, input.productId)) {
				await endPlanForDeletion({
					stripe: input.stripe,
					repository: input.repository,
					subscriptionId: subscription.id,
					householdId,
					workosUserId: latest.metadata.workosUserId || null,
					now: input.receivedAt
				});
			}
		}
		// A purged household has no rows to project onto; its late webhooks finish quietly so
		// Stripe stops retrying them.
		if (
			strayPlan ||
			deletion?.state === 'purged' ||
			!(await input.repository.householdExists(householdId))
		) {
			await input.repository.finishStripeEventWithoutProjection(
				input.event.id,
				input.receivedAt,
				eventDetail
			);
			return 'processed';
		}
		const eventCreatedAt = utcFromSeconds(input.event.created);
		const household = {
			stripe: input.stripe,
			repository: input.repository,
			productId: input.productId,
			householdId
		};
		/** Read again before every new try, because another event can have changed anything since. */
		let latest = subscription;
		for (let attempt = 0; attempt < MAX_PLACE_ATTEMPTS; attempt += 1) {
			if (attempt > 0) {
				latest = await input.stripe.subscriptions.retrieve(subscription.id, PROJECTED_SUBSCRIPTION);
			}
			const standing = await compareWithPlan({ ...household, subscription: latest });
			if (standing.is === 'over') {
				await input.repository.finishStripeEventWithoutProjection(
					input.event.id,
					input.receivedAt,
					eventDetail
				);
				return 'processed';
			}
			if (standing.is === 'double') {
				const confirmed = await confirmDoublePayment({
					...household,
					subscriptionId: subscription.id,
					now: input.receivedAt
				});
				if (confirmed) return await payBack(confirmed);
				continue;
			}
			const known = await input.repository.subscriptionByStripeId(subscription.id);
			const withdrawalUntil =
				paidPeriodSucceeded && !withdrawal
					? await readWithdrawalDeadline(input.stripe, subscription.id)
					: null;
			await input.repository.commitStripeProjection(
				input.event.id,
				projectionFromStripeSubscription({
					subscription: latest,
					householdId,
					subscriberUserId: latest.metadata.workosUserId || known?.subscriberUserId || null,
					eventId: input.event.id,
					eventCreatedAt,
					existing: known,
					paidPeriodSucceeded,
					reportsStatus: statusReportedByEvent(input.event) !== null
				}),
				input.receivedAt,
				paidPeriodSucceeded ? eventCreatedAt : null,
				standing.is === 'replaces' ? standing.plan : undefined,
				statusReportedByEvent(input.event),
				withdrawalUntil
			);
			// Another subscription can have taken the place since the comparison. One that ended or never
			// started needs none, but someone pays for this one.
			if (
				!subscriptionHasStarted(latest.status) ||
				(await input.repository.subscriptionByStripeId(subscription.id))
			) {
				return 'processed';
			}
		}
		throw new PlanUnsettledError();
	} catch (cause) {
		await input.repository.failStripeEvent(input.event.id, safeWebhookErrorCode(cause));
		throw cause;
	}
};

export const stripeEventFromRequest = async (input: {
	stripe: Stripe;
	request: Request;
	webhookSecret: string;
}): Promise<Stripe.Event> => {
	const signature = input.request.headers.get('stripe-signature');
	if (!signature) throw new StripeWebhookSignatureError();
	// Stripe signatures cover the exact raw body, so this route must never parse JSON first.
	const payload = await input.request.text();
	try {
		return await input.stripe.webhooks.constructEventAsync(
			payload,
			signature,
			input.webhookSecret,
			undefined,
			Stripe.createSubtleCryptoProvider()
		);
	} catch {
		throw new StripeWebhookSignatureError();
	}
};

const safeWebhookErrorCode = (cause: unknown): string => {
	if (cause instanceof Error && '_tag' in cause && typeof cause._tag === 'string') {
		return cause._tag.slice(0, 80);
	}
	return 'webhook_projection_failed';
};

/** Someone pays for a subscription that is neither the household's plan nor a double payment yet. */
export class PlanUnsettledError extends Error {
	readonly _tag = 'PlanUnsettledError';
	constructor() {
		super('A running subscription did not get its place. Stripe sends the event again.');
	}
}

export class StripeWebhookSignatureError extends Error {
	readonly _tag = 'StripeWebhookSignatureError';
	constructor() {
		super('The Stripe signature is invalid.');
	}
}
