import type Stripe from 'stripe';

import type { WithdrawalReceipt } from '$lib/domain/billing/contracts.js';
import { WITHDRAWAL_DAYS } from '$lib/domain/billing/withdrawal.js';

import { BillingConflictError } from './errors.js';
import {
	endSubscriptionNow,
	projectLiveSubscription,
	requireOwnSubscription
} from './plan-changes.js';
import type { BillingRepository, BillingSubscriptionRow, Withdrawal } from './repository.js';
import { stripeId } from './subscriptions.js';

const WITHDRAWAL_SECONDS = WITHDRAWAL_DAYS * 24 * 60 * 60;
const toIso = (seconds: number): string => new Date(seconds * 1_000).toISOString();

/** One paid invoice. Free ones, such as a trial's or a fully discounted year's, are left out. */
export interface PlanPayment {
	readonly invoiceId: string;
	readonly subscriptionId: string | null;
	readonly priceId: string | null;
	/** In seconds, as Stripe counts. */
	readonly paidAt: number;
	readonly amountMinor: number;
	readonly currency: string;
}

/** Everything a customer paid, oldest first. Stripe gives the newest 100, far more than one period. */
const planPayments = async (stripe: Stripe, customerId: string): Promise<PlanPayment[]> => {
	const invoices = await stripe.invoices.list({ customer: customerId, status: 'paid', limit: 100 });
	return invoices.data
		.filter(({ amount_paid }) => amount_paid > 0)
		.map((invoice) => ({
			invoiceId: invoice.id!,
			subscriptionId: stripeId(invoice.parent?.subscription_details?.subscription ?? null),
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
 * When a period to withdraw starts: at the first payment, and at the first payment for another price
 * or a new subscription. A renewal doesn't start one.
 *
 * The law counts from the contract and only once (BW 6:230o; CJEU C-565/22), but only when the price
 * was clear at the start of the trial. The first payment is never earlier, so nobody gets less.
 */
const periodStarts = (payments: readonly PlanPayment[]): number[] =>
	payments
		.filter((payment, index) => {
			const previous = payments[index - 1];
			return (
				payment.priceId !== previous?.priceId || payment.subscriptionId !== previous.subscriptionId
			);
		})
		.map(({ paidAt }) => paidAt);

/** Until when someone can withdraw. `null` before the first payment, when there is no end yet. */
export const withdrawalDeadline = (payments: readonly PlanPayment[]): string | null => {
	const last = periodStarts(payments).at(-1);
	return last === undefined ? null : toIso(last + WITHDRAWAL_SECONDS);
};

export const readWithdrawalDeadline = async (
	stripe: Stripe,
	customerId: string
): Promise<string | null> => withdrawalDeadline(await planPayments(stripe, customerId));

/**
 * Whether someone can withdraw from a subscription at `now`, and from which payment on they get
 * their money back. `refundFrom` is `null` when they paid nothing yet.
 */
export const openWithdrawal = (
	payments: readonly PlanPayment[],
	subscriptionId: string,
	now: string
): { readonly refundFrom: number | null } | null => {
	const nowSeconds = Date.parse(now) / 1_000;
	const refundFrom =
		periodStarts(payments).find((start) => nowSeconds < start + WITHDRAWAL_SECONDS) ?? null;
	const paidNothing = !payments.some((payment) => payment.subscriptionId === subscriptionId);
	return refundFrom !== null || paidNothing ? { refundFrom } : null;
};

/** A payment that lands after someone withdrew also goes back, but never one for a later plan. */
const goesBack = (payment: PlanPayment, withdrawal: Withdrawal): boolean =>
	payment.subscriptionId === withdrawal.subscriptionId
		? payment.paidAt >= (withdrawal.refundFrom ?? 0)
		: withdrawal.refundFrom !== null &&
			payment.paidAt >= withdrawal.refundFrom &&
			payment.paidAt <= Date.parse(withdrawal.submittedAt) / 1_000;

const alreadyRefunded = (cause: unknown): boolean =>
	typeof cause === 'object' &&
	cause !== null &&
	'code' in cause &&
	cause.code === 'charge_already_refunded';

/**
 * Pays an invoice back in full. No amount is named, so Stripe returns what is left and refuses a
 * second time. That holds for two requests at once and for a retry long after.
 */
const refundInvoice = async (stripe: Stripe, payment: PlanPayment): Promise<void> => {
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
				reason: 'requested_by_customer'
			});
		} catch (cause) {
			if (!alreadyRefunded(cause)) throw cause;
		}
	}
};

/** Ends the plan and pays back what belongs to a withdrawal. Every step is safe to repeat. */
export const settleWithdrawal = async (input: {
	stripe: Stripe;
	repository: BillingRepository;
	withdrawal: Withdrawal;
	now: string;
}): Promise<WithdrawalReceipt> => {
	const { stripe, repository, withdrawal } = input;
	const subscription = await endSubscriptionNow(
		stripe,
		withdrawal.subscriptionId,
		'Withdrawn within the legal period'
	);
	await projectLiveSubscription(stripe, repository, subscription.id);
	const payments = (await planPayments(stripe, stripeId(subscription.customer)!)).filter(
		(payment) => goesBack(payment, withdrawal)
	);
	for (const payment of payments) await refundInvoice(stripe, payment);
	const refund = payments[0]
		? {
				amountMinor: payments.reduce((total, { amountMinor }) => total + amountMinor, 0),
				currency: payments[0].currency
			}
		: null;
	await repository.finishWithdrawal({ withdrawal, refund, settledAt: input.now });
	return { submittedAt: withdrawal.submittedAt as `${string}Z`, refund };
};

/**
 * Withdraws from a plan when the period still allows it, and answers `null` when it doesn't. The
 * statement is stored before anything else happens, so the nightly maintenance can finish it.
 */
export const withdrawIfOpen = async (input: {
	stripe: Stripe;
	repository: BillingRepository;
	billing: BillingSubscriptionRow;
	workosUserId: string;
	now: string;
}): Promise<WithdrawalReceipt | null> => {
	const { stripe, repository, billing, now } = input;
	const subscriptionId = billing.stripeSubscriptionId;
	let withdrawal = await repository.withdrawal(subscriptionId);
	if (!withdrawal) {
		const payments = await planPayments(stripe, billing.stripeCustomerId);
		const open = openWithdrawal(payments, subscriptionId, now);
		if (!open) return null;
		withdrawal = await repository.recordWithdrawal(
			{ ...open, subscriptionId, householdId: billing.householdId, submittedAt: now },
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
	const billing = await requireOwnSubscription(
		input.repository,
		input.householdId,
		input.workosUserId
	);
	const receipt = await withdrawIfOpen({ ...input, billing });
	if (!receipt) throw new BillingConflictError('withdrawal_period_over');
	return receipt;
};

/** Ends the plan of a household that is being deleted. Within the period, the money goes back. */
export const endPlanForDeletion = async (input: {
	stripe: Stripe;
	repository: BillingRepository;
	billing: BillingSubscriptionRow;
	workosUserId: string;
	now: string;
}): Promise<WithdrawalReceipt['refund']> => {
	const { stripe, repository, billing } = input;
	// Someone who withdrew before already has their money, and hears nothing new about it.
	if (await repository.withdrawalIsSettled(billing.stripeSubscriptionId)) return null;
	const receipt = await withdrawIfOpen(input);
	if (receipt) return receipt.refund;
	await endSubscriptionNow(stripe, billing.stripeSubscriptionId, 'Household deleted');
	await projectLiveSubscription(stripe, repository, billing.stripeSubscriptionId);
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
