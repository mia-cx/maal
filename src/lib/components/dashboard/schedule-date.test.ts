import { afterEach, describe, expect, it } from 'vitest';
import { getLocale, overwriteGetLocale, type Locale } from '$lib/paraglide/runtime';
import { formatMinutes } from './meal-time';
import { addMonths, dateFromKey, dateKey, monthHeading, weekHeading } from './schedule-date';

const localeOfAddress = getLocale;

describe('the words of the plan in each language', () => {
	afterEach(() => overwriteGetLocale(localeOfAddress));

	it.each<{ locale: Locale; week: string; detail: string; month: string; duration: string }>([
		{
			locale: 'en',
			week: 'This week',
			detail: 'Week 35, August 2026',
			month: 'August',
			duration: '1 hr 15 min'
		},
		{
			locale: 'nl',
			week: 'Deze week',
			detail: 'Week 35, augustus 2026',
			month: 'Augustus',
			duration: '1 uur 15 min'
		},
		{
			locale: 'de',
			week: 'Diese Woche',
			detail: 'KW 35, August 2026',
			month: 'August',
			duration: '1 Std. 15 Min.'
		}
	])('$locale', ({ locale, week, detail, month, duration }) => {
		overwriteGetLocale(() => locale);
		const tuesday = new Date(2026, 7, 25);
		expect(weekHeading(tuesday, new Date(2026, 7, 28))).toEqual({ title: week, detail });
		expect(monthHeading(tuesday).title).toBe(month);
		expect(formatMinutes(75)).toBe(duration);
	});
});

describe('schedule date helpers', () => {
	it('round-trips valid date keys', () => {
		expect(dateKey(dateFromKey('2026-02-28'))).toBe('2026-02-28');
	});

	it('rejects normalized invalid date keys', () => {
		expect(() => dateFromKey('2026-02-31')).toThrow('Invalid date key');
		expect(() => dateFromKey('2026-13-01')).toThrow('Invalid date key');
	});

	it('clamps month arithmetic to the target month', () => {
		expect(dateKey(addMonths(new Date(2026, 0, 31), 1))).toBe('2026-02-28');
		expect(dateKey(addMonths(new Date(2024, 0, 31), 1))).toBe('2024-02-29');
	});
});
