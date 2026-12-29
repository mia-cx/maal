import type { GroceryRange } from '$lib/client/groceries/queries.js';
import type { MaalDatabase } from '$lib/client/local/database.js';
import { addDays } from '$lib/domain/groceries/list.js';
import { localDateOf } from '$lib/domain/meals/recipe-following.js';

/** The date it is now in `timeZone`. */
export const todayIn = (timeZone: string | null): string =>
	localDateOf(new Date().toISOString(), timeZone);

const isDate = (value: unknown): value is string =>
	typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value);

const daysBetween = (start: string, end: string): number =>
	Math.round((Date.parse(end) - Date.parse(start)) / 86_400_000);

/** From today to the end of the household's week, which starts on `weekStartsOn` (0 is Sunday). */
export const defaultRange = (today: string, weekStartsOn: number): GroceryRange => {
	const weekday = new Date(`${today}T00:00:00Z`).getUTCDay();
	return { start: today, end: addDays(today, (weekStartsOn + 6 - weekday + 7) % 7) };
};

/**
 * The days someone chose, as they are today. A first day that has passed becomes today. Once all of
 * them have passed, as many days follow from today: who shops for one day keeps shopping for one day.
 */
export const currentRange = (
	chosen: unknown,
	today: string,
	weekStartsOn: number
): GroceryRange => {
	if (typeof chosen !== 'object' || chosen === null) return defaultRange(today, weekStartsOn);
	const { start, end } = chosen as Partial<GroceryRange>;
	if (!isDate(start) || !isDate(end) || end < start) return defaultRange(today, weekStartsOn);
	if (end < today) return { start: today, end: addDays(today, daysBetween(start, end)) };
	return { start: start < today ? today : start, end };
};

const rangeKey = (profileId: string, householdId: string): string =>
	`groceries:${profileId}:${householdId}`;

export const readChosenRange = async (
	database: MaalDatabase,
	profileId: string,
	householdId: string
): Promise<unknown> => (await database.uiState.get(rangeKey(profileId, householdId)))?.value;

export const saveChosenRange = async (
	database: MaalDatabase,
	profileId: string,
	householdId: string,
	value: GroceryRange
): Promise<void> => {
	await database.uiState.put({ key: rangeKey(profileId, householdId), value });
};
