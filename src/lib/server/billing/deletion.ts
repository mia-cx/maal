import type Stripe from 'stripe';

import type { WithdrawalReceipt } from '$lib/domain/billing/contracts.js';

import { endCheckoutPage } from './checkout-page.js';
import { settleDoublePayment } from './double-payment.js';
import { BillingConflictError } from './errors.js';
import { endSubscriptionNow } from './plan-changes.js';
import { isMaalSubscription } from './pricing.js';
import {
	HOUSEHOLD_PURGE_CLAIM_CODE,
	type BillingRepository,
	type BillingSubscriptionRow,
	type HouseholdDeletionRow
} from './repository.js';
import { BillingConfigurationError } from './stripe.js';
import { openStripeSubscriptions, PROJECTED_SUBSCRIPTION } from './subscriptions.js';
import { endPlanForDeletion } from './withdrawal.js';

const RECOVERY_MILLISECONDS = 30 * 24 * 60 * 60 * 1_000;

const safeCode = (cause: unknown): string =>
	cause instanceof Error && '_tag' in cause && typeof cause._tag === 'string'
		? cause._tag.slice(0, 80)
		: 'household_deletion_failed';

/**
 * Ends the plan D1 knows and the `open` ones. Returns everything that is paid back. A subscription for
 * another product isn't the household's to end, also when D1 has it as the plan.
 */
const endHouseholdPlans = async (input: {
	stripe: Stripe;
	repository: BillingRepository;
	productId: string;
	billing: BillingSubscriptionRow;
	open: readonly Stripe.Subscription[];
	workosUserId: string;
	now: string;
}): Promise<WithdrawalReceipt['refund']> => {
	const { productId, billing, open, ...rest } = input;
	let amountMinor = 0;
	let currency: string | null = null;
	const known = await rest.stripe.subscriptions.retrieve(
		billing.stripeSubscriptionId,
		PROJECTED_SUBSCRIPTION
	);
	const plans = [known, ...open].filter((plan) => isMaalSubscription(plan, productId));
	for (const subscriptionId of new Set(plans.map(({ id }) => id))) {
		// A second payment that was already found isn't a withdrawal, also when this finishes it.
		const payment = await rest.repository.doublePayment(subscriptionId);
		const part = payment
			? await settleDoublePayment({ ...rest, payment })
			: await endPlanForDeletion({
					...rest,
					subscriptionId,
					householdId: billing.householdId
				});
		amountMinor += part?.amountMinor ?? 0;
		currency ??= part?.currency ?? null;
	}
	return currency === null ? null : { amountMinor, currency };
};

/**
 * Ends the household's plan and starts the 30 days in which it can be recovered. Unused time is not
 * paid back, unless the payer could still withdraw. When a step fails, asking again goes on from there.
 */
export const deleteHousehold = async (input: {
	stripe: Stripe;
	repository: BillingRepository;
	productId: string;
	householdId: string;
	requesterUserId: string;
	now: string;
}): Promise<HouseholdDeletionRow> => {
	const { stripe, repository, productId, householdId, requesterUserId, now } = input;
	const existing = await repository.deletionRequest(householdId);
	if (
		existing?.state === 'recoverable' ||
		existing?.state === 'purged' ||
		(existing?.state === 'requested' && existing.safeErrorCode === HOUSEHOLD_PURGE_CLAIM_CODE)
	) {
		return existing;
	}
	const billing = await repository.subscription(householdId);
	if (billing?.subscriberUserId && billing.subscriberUserId !== requesterUserId) {
		throw new BillingConflictError('billing_owner_required');
	}
	// A checkout can have completed while its webhook is on its way, so Stripe knows every plan of this
	// customer, and the plan bought on the last payment page. One that someone else pays for is theirs
	// to end. Nobody can pay on that page after this.
	const openPlans = async () => {
		const bought = await endCheckoutPage({ stripe, repository, householdId });
		const known = billing ? await openStripeSubscriptions(stripe, billing.stripeCustomerId) : [];
		return (bought ? [bought, ...known] : known).filter((plan) =>
			isMaalSubscription(plan, productId)
		);
	};
	if (
		(await openPlans()).some(
			({ metadata }) => metadata.workosUserId && metadata.workosUserId !== requesterUserId
		)
	) {
		throw new BillingConflictError('billing_owner_required');
	}
	const request = {
		householdId,
		requesterUserId,
		stripeCancellationId: billing?.stripeSubscriptionId ?? null,
		refundedAmountMinor: null,
		currency: null,
		// Trying again goes on with the same request. After a recovery it is a new one.
		requestedAt: existing && existing.state !== 'recovered' ? existing.requestedAt : now,
		recoverableUntil: null,
		purgedAt: null,
		safeErrorCode: null,
		updatedAt: now
	};
	await repository.upsertDeletionRequest({ ...request, state: 'cancelling' });
	try {
		const refund =
			billing &&
			(await endHouseholdPlans({
				stripe,
				repository,
				productId,
				billing,
				// Asked again now that the request is stored. The webhook of a checkout that completes
				// after this finds the request, and ends that plan itself.
				open: await openPlans(),
				workosUserId: requesterUserId,
				now
			}));
		const recoverableUntil = new Date(Date.parse(now) + RECOVERY_MILLISECONDS).toISOString();
		const refunded = {
			refundedAmountMinor: refund?.amountMinor ?? 0,
			currency: refund?.currency ?? null
		};
		await repository.upsertDeletionRequest({
			...request,
			...refunded,
			state: 'recoverable',
			recoverableUntil
		});
		await repository.audit({
			idempotencyKey: `household:${householdId}:deletion-requested`,
			householdId,
			actorUserId: requesterUserId,
			eventType: 'household_deletion_recoverable',
			occurredAt: now,
			safeDetails: { ...refunded, recoverableUntil }
		});
	} catch (cause) {
		await repository.upsertDeletionRequest({
			...request,
			state: 'failed',
			safeErrorCode: safeCode(cause)
		});
		throw cause;
	}
	return (await repository.deletionRequest(householdId))!;
};

export const recoverDeletedHousehold = async (input: {
	repository: BillingRepository;
	householdId: string;
	actorUserId: string;
	now: string;
}): Promise<void> => {
	const recovered = await input.repository.recoverHousehold(input.householdId, input.now);
	if (!recovered) throw new BillingConflictError('recovery_window_closed');
	await input.repository.audit({
		idempotencyKey: `household:${input.householdId}:recovered`,
		householdId: input.householdId,
		actorUserId: input.actorUserId,
		eventType: 'household_recovered_without_subscription',
		occurredAt: input.now
	});
};

/** Cancels every Maal plan Stripe still bills for a household that is about to be purged. */
const cancelOpenPlans = async (
	stripe: Stripe,
	repository: BillingRepository,
	productId: string | undefined,
	householdId: string
): Promise<void> => {
	const billing = await repository.subscription(householdId);
	if (!billing) return;
	for (const subscription of await openStripeSubscriptions(stripe, billing.stripeCustomerId)) {
		if (!productId) throw new BillingConfigurationError('STRIPE_PRODUCT_ID');
		if (!isMaalSubscription(subscription, productId)) continue;
		await endSubscriptionNow(stripe, subscription.id, 'Household purged after the recovery window');
	}
};

export const purgeExpiredHouseholds = async (input: {
	repository: BillingRepository;
	stripe: Stripe;
	/** Stripe's product for the Maal plan. Without it, a household with an open plan isn't purged. */
	productId?: string | undefined;
	now: string;
	deleteWorkOSOrganization: (householdId: string) => Promise<void>;
	householdLimit?: number;
	rowBatchSize?: number;
}): Promise<{ purged: string[]; pending: string[]; rowsDeleted: number }> => {
	const householdLimit = input.householdLimit ?? 10;
	await input.repository.claimExpiredRecoverableHouseholds(input.now, householdLimit);
	const householdIds = await input.repository.claimedHouseholdPurges(input.now, householdLimit);
	const purged: string[] = [];
	const pending: string[] = [];
	let rowsDeleted = 0;
	for (const householdId of householdIds) {
		await cancelOpenPlans(input.stripe, input.repository, input.productId, householdId);
		await input.deleteWorkOSOrganization(householdId);
		const result = await input.repository.purgeHouseholdContentBatch(
			householdId,
			input.now,
			input.rowBatchSize
		);
		rowsDeleted += result.rowsDeleted;
		(result.complete ? purged : pending).push(householdId);
	}
	return { purged, pending, rowsDeleted };
};
