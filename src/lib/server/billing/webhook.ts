import Stripe from 'stripe';

import { subscriptionIsOpen } from '$lib/domain/billing/capability.js';
import type { StripeSubscriptionStatus } from '$lib/domain/billing/contracts.js';
import { reportError } from '$lib/server/observability/report-error.js';

import type { BillingRepository, HouseholdDeletionRow } from './repository.js';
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

export const processStripeWebhook = async (input: {
	stripe: Stripe;
	repository: BillingRepository;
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
			await endPlanForDeletion({
				stripe: input.stripe,
				repository: input.repository,
				subscriptionId: subscription.id,
				householdId,
				workosUserId: subscription.metadata.workosUserId || null,
				now: input.receivedAt
			});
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
		// An event for a different subscription than the projected row is normally a superseded
		// duplicate, but a replacement subscription can legitimately arrive before the old one's
		// cancellation event. When the row's subscription is still open in D1, ask Stripe whether
		// it actually ended; only then may this event replace it.
		const row = await input.repository.subscription(householdId);
		let replacesEndedSubscriptionId: string | undefined;
		if (
			row !== null &&
			row.stripeSubscriptionId !== subscription.id &&
			subscriptionIsOpen(row.status)
		) {
			const displaced = await input.stripe.subscriptions.retrieve(row.stripeSubscriptionId);
			if (displaced && subscriptionIsOpen(effectiveStripeStatus(displaced))) {
				await input.repository.finishStripeEventWithoutProjection(
					input.event.id,
					input.receivedAt,
					eventDetail
				);
				return 'processed';
			}
			replacesEndedSubscriptionId = row.stripeSubscriptionId;
		}
		const eventCreatedAt = utcFromSeconds(input.event.created);
		const withdrawalUntil =
			paidPeriodSucceeded && !withdrawal
				? await readWithdrawalDeadline(input.stripe, subscription.id)
				: null;
		await input.repository.commitStripeProjection(
			input.event.id,
			projectionFromStripeSubscription({
				subscription,
				householdId,
				subscriberUserId: subscription.metadata.workosUserId || existing?.subscriberUserId || null,
				eventId: input.event.id,
				eventCreatedAt,
				existing,
				paidPeriodSucceeded,
				reportsStatus: statusReportedByEvent(input.event) !== null
			}),
			input.receivedAt,
			paidPeriodSucceeded ? eventCreatedAt : null,
			replacesEndedSubscriptionId,
			statusReportedByEvent(input.event),
			withdrawalUntil
		);
		return 'processed';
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

export class StripeWebhookSignatureError extends Error {
	readonly _tag = 'StripeWebhookSignatureError';
	constructor() {
		super('The Stripe signature is invalid.');
	}
}
