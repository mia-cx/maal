import { subscriptionIsOpen } from './capability.js';
import type { BillingCapability } from './contracts.js';

/**
 * How long after a first payment someone can withdraw and get everything back. The law gives 14 days,
 * counted from the next day, and moves an end on a weekend or public holiday to the next working day.
 * Six more days cover the longest run of those in any EU country, and every time zone.
 */
export const WITHDRAWAL_DAYS = 20 as const;

/** Whether the person who pays can withdraw now. Without a date nothing was paid, so there is no end. */
export const canWithdraw = (
	{
		withdrawalUntil,
		stripeStatus
	}: Pick<BillingCapability, 'stripeStatus'> & { readonly withdrawalUntil?: string | null },
	now: number
): boolean =>
	withdrawalUntil
		? now < Date.parse(withdrawalUntil)
		: stripeStatus !== null && subscriptionIsOpen(stripeStatus);
