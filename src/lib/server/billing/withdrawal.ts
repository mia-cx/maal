import type Stripe from 'stripe';

import type { WithdrawalReceipt } from '$lib/domain/billing/contracts.js';
import { WITHDRAWAL_DAYS } from '$lib/domain/billing/withdrawal.js';

import { BillingConflictError } from './errors.js';
import {
	endSubscriptionNow,
	projectLiveSubscription,
	requireOwnSubscription
} from './plan-changes.js';
import type { BillingRepository, Withdrawal } from './repository.js';
import { stripeId } from './subscriptions.js';

const WITHDRAWAL_SECONDS = WITHDRAWAL_DAYS * 24 * 60 * 60;
const toIso = (seconds: number): string => new Date(seconds * 1_000).toISOString();

/** One paid invoice. Free ones, such as a trial's or a fully discounted year's, are left out. */
export interface PlanPayment {
	readonly invoiceId: string;
	readonly priceId: string | null;
	/** In seconds, as Stripe counts. */
	readonly paidAt: number;
	readonly amountMinor: number;
	readonly currency: string;
}

/**
 * Everything paid for one subscription, oldest first. Never by customer: a household keeps its
 * customer when someone else subscribes. Stripe gives the newest 100, far more than one period.
 */
const planPayments = async (stripe: Stripe, subscriptionId: string): Promise<PlanPayment[]> => {
	const invoices = await stripe.invoices.list({
		subscription: subscriptionId,
		status: 'paid',
		limit: 100
	});
	return invoices.data
		.filter(({ amount_paid }) => amount_paid > 0)
		.map((invoice) => ({
			invoiceId: invoice.id!,
			priceId: stripeId(
				invoice.lines.data.find(({ pricing }) => pricing?.price_details)?.pricing?.price_details
					?.price ?? null
			),
			paidAt: invoice.status_transitions.paid_at ?? invoice.created,
			amountMinor: invoice.amount_paid,
			currency: invoice.currency
		}))
		.sort((left, right) => left.paidAt - right.paidAt);
};

/**
 * When a period to withdraw starts: at the first payment, and at the first payment for another price.
 * A renewal doesn't start one.
 *
 * The law counts from the contract and only once (BW 6:230o; CJEU C-565/22), but only when the price
 * was clear at the start of the trial. The first payment is never earlier, so nobody gets less.
 */
const periodStarts = (payments: readonly PlanPayment[]): number[] =>
	payments
		.filter(({ priceId }, index) => index === 0 || priceId !== payments[index - 1]!.priceId)
		.map(({ paidAt }) => paidAt);

/** Until when someone can withdraw. `null` before the first payment, when there is no end yet. */
export const withdrawalDeadline = (payments: readonly PlanPayment[]): string | null => {
	const last = periodStarts(payments).at(-1);
	return last === undefined ? null : toIso(last + WITHDRAWAL_SECONDS);
};

export const readWithdrawalDeadline = async (
	stripe: Stripe,
	subscriptionId: string
): Promise<string | null> => withdrawalDeadline(await planPayments(stripe, subscriptionId));

/**
 * Whether someone can withdraw from a subscription at `now`, and from which payment on they get
 * their money back. `refundFrom` is `null` when they paid nothing yet.
 */
export const openWithdrawal = (
	payments: readonly PlanPayment[],
	now: string
): { readonly refundFrom: number | null } | null => {
	if (payments.length === 0) return { refundFrom: null };
	const nowSeconds = Date.parse(now) / 1_000;
	const refundFrom = periodStarts(payments).find(
		(start) => nowSeconds < start + WITHDRAWAL_SECONDS
	);
	return refundFrom === undefined ? null : { refundFrom };
};

const alreadyRefunded = (cause: unknown): boolean =>
	typeof cause === 'object' &&
	cause !== null &&
	'code' in cause &&
	cause.code === 'charge_already_refunded';

/**
 * Pays an invoice back in full. No amount is named, so Stripe returns what is left and refuses a
 * second time. That holds for two requests at once and for a retry long after.
 */
const refundInvoice = async (
	stripe: Stripe,
	payment: PlanPayment,
	reason: Stripe.RefundCreateParams.Reason
): Promise<void> => {
	const paid = await stripe.invoicePayments.list({
		invoice: payment.invoiceId,
		status: 'paid',
		limit: 100
	});
	for (const { payment: source } of paid.data) {
		const paymentIntent = stripeId(source.payment_intent ?? null);
		const charge = stripeId(source.charge ?? null);
		if (!paymentIntent && !charge) continue;
		try {
			await stripe.refunds.create({
				...(paymentIntent ? { payment_intent: paymentIntent } : { charge: charge! }),
				reason
			});
		} catch (cause) {
			if (!alreadyRefunded(cause)) throw cause;
		}
	}
};

/**
 * Ends a subscription at once and pays back everything that was paid for it, or only what was paid
 * since `from`, in seconds. Every step is safe to repeat.
 */
export const endAndPayBack = async (input: {
	stripe: Stripe;
	repository: BillingRepository;
	subscriptionId: string;
	comment: string;
	reason: Stripe.RefundCreateParams.Reason;
	from?: number | null;
}): Promise<WithdrawalReceipt['refund']> => {
	const { stripe, repository, subscriptionId } = input;
	await endSubscriptionNow(stripe, subscriptionId, input.comment);
	await projectLiveSubscription(stripe, repository, subscriptionId);
	// Without an end, so a payment that lands later also goes back.
	const payments = (await planPayments(stripe, subscriptionId)).filter(
		({ paidAt }) => paidAt >= (input.from ?? 0)
	);
	for (const payment of payments) await refundInvoice(stripe, payment, input.reason);
	return payments[0]
		? {
				amountMinor: payments.reduce((total, { amountMinor }) => total + amountMinor, 0),
				currency: payments[0].currency
			}
		: null;
};

/** Ends the plan and pays back what belongs to a withdrawal. Every step is safe to repeat. */
export const settleWithdrawal = async (input: {
	stripe: Stripe;
	repository: BillingRepository;
	withdrawal: Withdrawal;
	now: string;
}): Promise<WithdrawalReceipt> => {
	const { stripe, repository, withdrawal } = input;
	const refund = await endAndPayBack({
		stripe,
		repository,
		subscriptionId: withdrawal.subscriptionId,
		comment: 'Withdrawn within the legal period',
		reason: 'requested_by_customer',
		from: withdrawal.refundFrom
	});
	await repository.finishWithdrawal({ withdrawal, refund, settledAt: input.now });
	return { submittedAt: withdrawal.submittedAt as `${string}Z`, refund };
};

interface PlanToEnd {
	readonly stripe: Stripe;
	readonly repository: BillingRepository;
	readonly subscriptionId: string;
	readonly householdId: string;
	/** Who asked, or `null` when Maal ends it for someone it doesn't know. */
	readonly workosUserId: string | null;
	readonly now: string;
}

/**
 * Withdraws from a plan when the period still allows it, and answers `null` when it doesn't. The
 * statement is stored before anything else happens, so the nightly maintenance can finish it.
 */
const withdrawIfOpen = async (input: PlanToEnd): Promise<WithdrawalReceipt | null> => {
	const { stripe, repository, subscriptionId, householdId, now } = input;
	let withdrawal = await repository.withdrawal(subscriptionId);
	if (!withdrawal) {
		const open = openWithdrawal(await planPayments(stripe, subscriptionId), now);
		if (!open) return null;
		withdrawal = await repository.recordWithdrawal(
			{ ...open, subscriptionId, householdId, submittedAt: now },
			input.workosUserId
		);
	}
	return settleWithdrawal({ stripe, repository, withdrawal, now });
};

export const withdrawFromPlan = async (input: {
	stripe: Stripe;
	repository: BillingRepository;
	householdId: string;
	workosUserId: string;
	now: string;
}): Promise<WithdrawalReceipt> => {
	const { stripeSubscriptionId: subscriptionId } = await requireOwnSubscription(
		input.repository,
		input.householdId,
		input.workosUserId
	);
	const receipt = await withdrawIfOpen({ ...input, subscriptionId });
	if (!receipt) throw new BillingConflictError('withdrawal_period_over');
	return receipt;
};

/** Ends one plan of a household that is being deleted. Within the period, the money goes back. */
export const endPlanForDeletion = async (
	input: PlanToEnd
): Promise<WithdrawalReceipt['refund']> => {
	const { stripe, repository, subscriptionId } = input;
	// Someone who withdrew before already has their money, and hears nothing new about it.
	if (await repository.withdrawalIsSettled(subscriptionId)) return null;
	const receipt = await withdrawIfOpen(input);
	if (receipt) return receipt.refund;
	await endSubscriptionNow(stripe, subscriptionId, 'Household deleted');
	await projectLiveSubscription(stripe, repository, subscriptionId);
	return null;
};

/** Finishes withdrawals that stopped halfway, for example because Stripe was unreachable. */
export const settlePendingWithdrawals = async (input: {
	stripe: Stripe;
	repository: BillingRepository;
	now: string;
	limit?: number;
}): Promise<{ settled: number; pending: number }> => {
	let settled = 0;
	let pending = 0;
	for (const withdrawal of await input.repository.pendingWithdrawals(input.limit)) {
		try {
			await settleWithdrawal({ ...input, withdrawal });
			settled += 1;
		} catch {
			pending += 1;
		}
	}
	return { settled, pending };
};

/** Stripe gave the money back to Maal. Someone has to pay it out another way. */
export class RefundFailedError extends Error {
	readonly _tag = 'RefundFailedError';
	constructor() {
		super('A refund did not reach the customer.');
	}
}
