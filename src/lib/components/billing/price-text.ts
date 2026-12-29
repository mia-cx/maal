import type { BillingPrice } from '$lib/domain/billing/contracts.js';
import * as m from '$lib/paraglide/messages.js';
import { getLocale } from '$lib/paraglide/runtime.js';

/** "€3" or "€2.50", in the reader's language. */
export const moneyText = ({
	amountMinor,
	currency
}: Pick<BillingPrice, 'amountMinor' | 'currency'>): string =>
	new Intl.NumberFormat(getLocale(), {
		style: 'currency',
		currency,
		minimumFractionDigits: amountMinor % 100 === 0 ? 0 : 2
	}).format(amountMinor / 100);

const perInterval = {
	week: m.landing_per_week,
	month: m.landing_per_month,
	year: m.landing_per_year
};

/** "per month", or "per 3 months". */
export const periodText = ({
	interval,
	intervalCount
}: Pick<BillingPrice, 'interval' | 'intervalCount'>): string => {
	if (intervalCount === 1) return perInterval[interval]();
	const length = { style: 'unit', unit: interval, unitDisplay: 'long' } as const;
	return m.landing_per_period({
		period: new Intl.NumberFormat(getLocale(), length).format(intervalCount)
	});
};

export const longDate = (date: string): string =>
	new Date(date).toLocaleDateString(getLocale(), { dateStyle: 'long' });
