import * as m from '$lib/paraglide/messages';
import { getLocale } from '$lib/paraglide/runtime';
import { dateKey as formatDateKey, parseDateKey } from '$lib/plan/date-key';
import { dateFormat } from './date-format';

const dayMs = 24 * 60 * 60 * 1000;

export type WeekStartsOn = 'sunday' | 'monday';

export const addDays = (date: Date, days: number): Date => {
	const next = new Date(date);
	next.setDate(next.getDate() + days);
	return next;
};

export const addMonths = (date: Date, months: number): Date => {
	const targetMonth = date.getMonth() + months;
	const lastDayOfTargetMonth = new Date(date.getFullYear(), targetMonth + 1, 0).getDate();
	return new Date(
		date.getFullYear(),
		targetMonth,
		Math.min(date.getDate(), lastDayOfTargetMonth),
		date.getHours(),
		date.getMinutes(),
		date.getSeconds(),
		date.getMilliseconds()
	);
};

export const startOfDay = (date: Date): Date =>
	new Date(date.getFullYear(), date.getMonth(), date.getDate());

export const startOfWeek = (date: Date, weekStartsOn: WeekStartsOn = 'monday'): Date => {
	const start = startOfDay(date);
	const day = start.getDay();
	const offset = weekStartsOn === 'sunday' ? -day : day === 0 ? -6 : 1 - day;
	return addDays(start, offset);
};

export const startOfMonthGrid = (date: Date, weekStartsOn: WeekStartsOn = 'monday'): Date =>
	startOfWeek(new Date(date.getFullYear(), date.getMonth(), 1), weekStartsOn);

export const monthGridDays = (date: Date, weekStartsOn: WeekStartsOn = 'monday'): Date[] => {
	const start = startOfMonthGrid(date, weekStartsOn);
	return Array.from({ length: 42 }, (_, index) => addDays(start, index));
};

export const dailyScrollDays = (date: Date): Date[] => {
	const start = addDays(startOfDay(date), -21);
	return Array.from({ length: 63 }, (_, index) => addDays(start, index));
};

export const dateKey = formatDateKey;

export const dateFromKey = (key: string): Date => {
	const date = parseDateKey(key);
	if (!date) throw new Error(`Invalid date key: ${key}`);
	return date;
};

const dayFormat = { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' } as const;
const monthFormat = { month: 'long', year: 'numeric' } as const;

const inWords = (date: Date, format: Intl.DateTimeFormatOptions): string =>
	dateFormat(getLocale(), format).format(date);

/** Most languages write "dinsdag" and "deze week" in lower case, but not at the start of a line. */
const asHeading = (text: string): string =>
	text.charAt(0).toLocaleUpperCase(getLocale()) + text.slice(1);

/** "yesterday", "this week" or "next week", for the period before, around and after now. */
const relativeName = (offset: number, unit: 'day' | 'week'): string | undefined =>
	Math.abs(offset) <= 1
		? new Intl.RelativeTimeFormat(getLocale(), { numeric: 'auto' }).format(offset, unit)
		: undefined;

export const formatDayHeading = (date: Date, reference = new Date()): string => {
	const dayOffset = Math.round(
		(startOfDay(date).getTime() - startOfDay(reference).getTime()) / dayMs
	);
	const relative = relativeName(dayOffset, 'day');
	const day = inWords(date, dayFormat);
	return asHeading(relative ? `${relative}, ${day}` : day);
};

/** "August 2026", for a label. */
export const formatMonth = (date: Date): string => asHeading(inWords(date, monthFormat));

/** "Week 35, August 2026", for a label. */
export const formatWeek = (date: Date): string =>
	`${m.plan_week_number({ number: isoWeekNumber(date) })}, ${inWords(date, monthFormat)}`;

/** The short names of the days, from the day a week starts on. */
export const weekdayNames = (weekStartsOn: WeekStartsOn): string[] => {
	const monday = new Date(2024, 0, 1);
	const start = weekStartsOn === 'sunday' ? addDays(monday, -1) : monday;
	return Array.from({ length: 7 }, (_, index) =>
		inWords(addDays(start, index), { weekday: 'short' })
	);
};

/** What the schedule shows right now: a name for the period, and where it sits in the year. */
export type ScheduleHeading = { title: string; detail: string };

export const weekHeading = (
	date: Date,
	reference = new Date(),
	weekStartsOn: WeekStartsOn = 'monday'
): ScheduleHeading => {
	const weekStart = startOfWeek(date, weekStartsOn);
	const relativeWeekIndex = Math.round(
		(weekStart.getTime() - startOfWeek(reference, weekStartsOn).getTime()) / (7 * dayMs)
	);
	const relative = relativeName(relativeWeekIndex, 'week');
	return relative
		? { title: asHeading(relative), detail: formatWeek(date) }
		: { title: m.plan_week_number({ number: isoWeekNumber(date) }), detail: formatMonth(date) };
};

export const monthHeading = (date: Date): ScheduleHeading => ({
	title: asHeading(inWords(date, { month: 'long' })),
	detail: String(date.getFullYear())
});

const isoWeekThursday = (date: Date): Date => {
	const target = startOfDay(date);
	const dayNumber = (target.getDay() + 6) % 7;
	target.setDate(target.getDate() - dayNumber + 3);
	return target;
};

export const isoWeekYear = (date: Date): number => isoWeekThursday(date).getFullYear();

export const isoWeekNumber = (date: Date): number => {
	const target = isoWeekThursday(date);
	const firstThursday = new Date(target.getFullYear(), 0, 4);
	const firstDayNumber = (firstThursday.getDay() + 6) % 7;
	firstThursday.setDate(firstThursday.getDate() - firstDayNumber + 3);
	return 1 + Math.round((target.getTime() - firstThursday.getTime()) / (7 * dayMs));
};

export const isSameMonth = (left: Date, right: Date): boolean =>
	left.getFullYear() === right.getFullYear() && left.getMonth() === right.getMonth();

export const isToday = (date: Date, now = new Date()): boolean =>
	startOfDay(date).getTime() === startOfDay(now).getTime();
