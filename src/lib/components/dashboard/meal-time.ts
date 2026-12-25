import { getLocale } from '$lib/paraglide/runtime';
import { dateFormat } from './date-format';
import type { Meal } from './schedule-types';

const dayMinutes = 24 * 60;
/** From this hour on, a meal without a time counts as eaten or skipped, so it can be checked in. */
const eveningMinutes = 18 * 60;

export const minutesFromTime = (time: string): number | null => {
	const match = /^(\d{2}):(\d{2})(?::\d{2})?$/.exec(time);
	return match ? Number(match[1]) * 60 + Number(match[2]) : null;
};

export const timeFromMinutes = (minutes: number): string => {
	const wrapped = ((minutes % dayMinutes) + dayMinutes) % dayMinutes;
	const hours = String(Math.floor(wrapped / 60)).padStart(2, '0');
	return `${hours}:${String(wrapped % 60).padStart(2, '0')}`;
};

/** How long the meal cooks, in minutes: what it takes the household, and otherwise what the recipe says. */
export const cookMinutes = (meal: Meal): number =>
	meal.adjustedCookTimeMinutes ?? meal.cookTimeMinutes ?? 0;

/** When to start cooking, counted back from when the meal is on the table. */
export const startCookingTime = (meal: Meal): string | undefined => {
	if (!meal.time) return;
	const eatingTime = minutesFromTime(meal.time);
	return eatingTime === null ? meal.time : timeFromMinutes(eatingTime - cookMinutes(meal));
};

/** Kept for the same reason as in `dateFormat`. */
const unitFormats = new Map<string, Intl.NumberFormat>();

const formatUnit = (value: number, unit: 'hour' | 'minute'): string => {
	const key = `${getLocale()} ${unit}`;
	const format =
		unitFormats.get(key) ??
		new Intl.NumberFormat(getLocale(), { style: 'unit', unit, unitDisplay: 'short' });
	unitFormats.set(key, format);
	return format.format(value);
};

/** "25 min", "1 hr" or "1 hr 15 min", in the words of the language. */
export const formatMinutes = (minutes: number): string => {
	if (minutes < 60) return formatUnit(minutes, 'minute');
	const hours = formatUnit(Math.floor(minutes / 60), 'hour');
	const rest = minutes % 60;
	return rest ? `${hours} ${formatUnit(rest, 'minute')}` : hours;
};

const zonedParts = (
	date: Date,
	timeZone: string | undefined,
	locale: string,
	options: Intl.DateTimeFormatOptions
): Record<string, string> =>
	Object.fromEntries(
		dateFormat(locale, { ...options, timeZone })
			.formatToParts(date)
			.map(({ type, value }) => [type, value])
	);

/** True once the meal's moment has passed in its household's time zone. */
export const mealCanCheckIn = (meal: Meal, now: Date): boolean => {
	if (!meal.date) return false;
	const day = zonedParts(now, meal.householdTimeZone, 'en-CA', {
		year: 'numeric',
		month: '2-digit',
		day: '2-digit'
	});
	const today = `${day.year}-${day.month}-${day.day}`;
	if (meal.date !== today) return meal.date < today;
	const clock = zonedParts(now, meal.householdTimeZone, 'en-GB', {
		hour: '2-digit',
		minute: '2-digit',
		hourCycle: 'h23'
	});
	const nowMinutes = Number(clock.hour) * 60 + Number(clock.minute);
	const mealMinutes = meal.time ? minutesFromTime(meal.time) : null;
	return nowMinutes >= eveningMinutes || (mealMinutes !== null && mealMinutes <= nowMinutes);
};
