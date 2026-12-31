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
	type HouseholdDeletionRow
} from './repository.js';
import { openStripeSubscriptions, PROJECTED_SUBSCRIPTION } from './subscriptions.js';
import { endPlanForDeletion } from './withdrawal.js';

const RECOVERY_MILLISECONDS = 30 * 24 * 60 * 60 * 1_000;

const safeCode = (cause: unknown): string =>
	cause instanceof Error && '_tag' in cause && typeof cause._tag === 'string'
		? cause._tag.slice(0, 80)
		: 'household_deletion_failed';

/**
 * Ends these plans, and pays each back to whoever pays for it. Returns everything that is paid back. A
 * subscription for another product isn't the household's to end, also when D1 has it as the plan.
 */
const endHouseholdPlans = async (input: {
	stripe: Stripe;
	repository: BillingRepository;
	productId: string;
	householdId: string;
	subscriptionIds: ReadonlySet<string>;
	requesterUserId: string;
	now: string;
}): Promise<WithdrawalReceipt['refund']> => {
	const { productId, subscriptionIds, requesterUserId, ...rest } = input;
	let amountMinor = 0;
	let currency: string | null = null;
	for (const subscriptionId of subscriptionIds) {
		const plan = await rest.stripe.subscriptions.retrieve(subscriptionId, PROJECTED_SUBSCRIPTION);
		if (!isMaalSubscription(plan, productId)) continue;
		// A second payment that was already found isn't a withdrawal, also when this finishes it.
		const payment = await rest.repository.doublePayment(subscriptionId);
		const part = payment
			? await settleDoublePayment({ ...rest, payment })
			: await endPlanForDeletion({
					...rest,
					subscriptionId,
					workosUserId: plan.metadata.workosUserId || requesterUserId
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
	const readPlans = async () => {
		const bought = await endCheckoutPage({ stripe, repository, householdId });
		// After the page, because what was bought on it can have become the household's plan since.
		const row = await repository.subscription(householdId);
		const known = row ? await openStripeSubscriptions(stripe, row.stripeCustomerId) : [];
		const open = (bought ? [bought, ...known] : known).filter((plan) =>
			isMaalSubscription(plan, productId)
		);
		return { rowId: row?.stripeSubscriptionId ?? null, open };
	};
	const { rowId, open } = await readPlans();
	if (
		open.some(({ metadata }) => metadata.workosUserId && metadata.workosUserId !== requesterUserId)
	) {
		throw new BillingConflictError('billing_owner_required');
	}
	const retried = existing && existing.state !== 'recovered' ? existing : null;
	const running = open.find(({ id }) => id === rowId) ?? open[0];
	const request = {
		householdId,
		requesterUserId,
		// The plan this deletion ends, which D1 may not know yet. It never counts again after a recovery.
		stripeCancellationId: running?.id ?? retried?.stripeCancellationId ?? rowId,
		refundedAmountMinor: null,
		currency: null,
		// Trying again goes on with the same request. After a recovery it is a new one.
		requestedAt: retried?.requestedAt ?? now,
		recoverableUntil: null,
		purgedAt: null,
		safeErrorCode: null,
		updatedAt: now
	};
	await repository.upsertDeletionRequest({ ...request, state: 'cancelling' });
	try {
		// Read again now that the request is stored. The webhook of a checkout that completes after this
		// finds the request, and ends that plan itself.
		const latest = await readPlans();
		const refund = await endHouseholdPlans({
			stripe,
			repository,
			productId,
			householdId,
			subscriptionIds: new Set(
				[request.stripeCancellationId, latest.rowId, ...latest.open.map(({ id }) => id)].filter(
					(id) => id !== null
				)
			),
			requesterUserId,
			now
		});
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
	productId: string,
	householdId: string
): Promise<void> => {
	const billing = await repository.subscription(householdId);
	if (!billing) return;
	for (const subscription of await openStripeSubscriptions(stripe, billing.stripeCustomerId)) {
		if (!isMaalSubscription(subscription, productId)) continue;
		await endSubscriptionNow(stripe, subscription.id, 'Household purged after the recovery window');
	}
};

export const purgeExpiredHouseholds = async (input: {
	repository: BillingRepository;
	stripe: Stripe;
	productId: string;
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
