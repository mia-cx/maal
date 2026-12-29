/** How the grocery list and pantry say things: names, amounts and days, in the reader's language. */
import type { GroceryFoods } from '$lib/client/groceries/queries.js';
import { dateFormat } from '$lib/components/dashboard/date-format.js';
import { dateFromKey } from '$lib/components/dashboard/schedule-date.js';
import type { GroceryAmount, GroceryRow } from '$lib/domain/groceries/list.js';
import { COUNT_UNIT_ID } from '$lib/domain/taxonomy/regional-units.js';
import * as m from '$lib/paraglide/messages.js';
import { getLocale } from '$lib/paraglide/runtime.js';
import {
	convertAmount,
	convertMeasure,
	formatAmount,
	formatMeasure,
	measureToBuy
} from '$lib/taxonomy/measures.js';
import type { MeasurePreferences } from '$lib/taxonomy/preferences.js';

export interface GroceryWords {
	readonly names: GroceryFoods['names'];
	readonly preferences: MeasurePreferences;
}

type NamedRow = Pick<GroceryRow, 'foodId' | 'label' | 'amounts'>;

/**
 * "carrots" for more than one, also by weight, but "chicken" for 250 g of one. Inside a sentence, so
 * in lower case where the language has that.
 */
export const foodName = (
	{ foodId, label, amounts }: NamedRow,
	{ names, preferences }: GroceryWords
): string => {
	const { foods, units } = preferences;
	const food = foods[foodId ?? ''];
	if (food?.name) return food.name;
	const name = names[foodId ?? ''];
	if (!name) return label;
	const isOne =
		amounts.length > 0 &&
		amounts.every(({ quantity, unitId }) => {
			const pieces = unitId && convertAmount(quantity, unitId, COUNT_UNIT_ID, food, units);
			return typeof pieces === 'number' && pieces <= 1;
		});
	return isOne ? name.one : name.other;
};

export const asHeading = (text: string): string =>
	text.charAt(0).toLocaleUpperCase(getLocale()) + text.slice(1);

const amountText = (
	amount: GroceryAmount,
	foodId: string | null,
	{ preferences }: GroceryWords,
	toBuy: boolean
): string => {
	const measure = { quantity: amount.quantity, quantityMax: null, unitId: amount.unitId };
	const shown = toBuy
		? measureToBuy(measure, preferences, foodId)
		: convertMeasure(measure, preferences, { foodId, isTotal: true });
	return amount.unitLabel === null
		? formatMeasure(shown, preferences)
		: `${formatAmount(shown, preferences.locale)} ${amount.unitLabel}`;
};

/** "900 g", or "300 g + 2 cans" for amounts that can't be added up. */
export const amountsText = (
	amounts: readonly GroceryAmount[],
	foodId: string | null,
	words: GroceryWords,
	{ toBuy = false }: { toBuy?: boolean } = {}
): string => amounts.map((amount) => amountText(amount, foodId, words, toBuy)).join(' + ');

/** How much a row is about. What is still to buy is rounded up, because half an onion isn't sold. */
export const rowAmount = (row: GroceryRow, words: GroceryWords): string =>
	amountsText(row.amounts, row.foodId, words, { toBuy: row.status === 'list' });

const capitalized = (text: string, isStart: boolean): string => (isStart ? asHeading(text) : text);

/** "today", "Tuesday", or "Tuesday 5 January" once a week has passed. */
const dayName = (date: string, today: string): string => {
	const days = Math.round(
		(dateFromKey(date).getTime() - dateFromKey(today).getTime()) / 86_400_000
	);
	if (days === 0) {
		return new Intl.RelativeTimeFormat(getLocale(), { numeric: 'auto' }).format(0, 'day');
	}
	return dateFormat(
		getLocale(),
		days < 7 ? { weekday: 'long' } : { weekday: 'long', day: 'numeric', month: 'long' }
	).format(dateFromKey(date));
};

/** "Tuesday and Friday". */
export const daysText = (dates: readonly string[], today: string): string =>
	new Intl.ListFormat(getLocale(), { type: 'conjunction' }).format(
		[...new Set(dates)].toSorted().map((date) => dayName(date, today))
	);

/** "Today – Sun 3 Jan". */
export const rangeText = (
	{ start, end }: { readonly start: string; readonly end: string },
	today: string
): string => {
	const short = (date: string): string =>
		date === today
			? m.plan_today()
			: dateFormat(getLocale(), { weekday: 'short', day: 'numeric', month: 'short' }).format(
					dateFromKey(date)
				);
	return start === end
		? capitalized(short(start), true)
		: `${capitalized(short(start), true)} – ${short(end)}`;
};

/** The open items as plain text, one on each line: "900 g rice". */
export const listAsText = (rows: readonly GroceryRow[], words: GroceryWords): string =>
	rows
		.filter(({ status }) => status === 'list')
		.map((row) => [rowAmount(row, words), foodName(row, words)].filter(Boolean).join(' '))
		.join('\n');
