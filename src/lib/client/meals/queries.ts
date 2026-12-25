import { liveQuery } from 'dexie';
import { Schema } from 'effect';

import type { MaalDatabase } from '$lib/client/local/database.js';
import { decodeRowsInParts, isDeletedRow } from '$lib/client/local/decode-rows.js';
import { mapInParts } from '$lib/client/local/in-parts.js';
import type { LocalAggregateRecord } from '$lib/client/local/records.js';
import { LocalDateSchema } from '$lib/domain/contracts/primitives.js';
import {
	MealCheckInSchema,
	StoredMealSchema,
	isLiveMeal,
	type LiveMeal,
	type MealAggregate,
	type MealCheckIn
} from '$lib/domain/meals/schema.js';

import { loadMealResolution, resolveLocalMeal } from './resolution.js';

export type MealCalendarRange = Readonly<{ start: string; end: string }>;

export type MealCalendarRangeRead = Readonly<{
	householdId: string;
	start: string;
	end: string;
	mealIndex: '[householdId+date]';
	mealRowsRead: number;
	checkInIndex: 'mealId';
	checkInRowsRead: number;
}>;

/** IDs of damaged records a read left out. `recipes` are recipes with a damaged version. */
export type UnreadableMealRecords = Readonly<{
	meals: readonly string[];
	checkIns: readonly string[];
	recipes: readonly string[];
}>;

export type MealCalendarRangeResult = Readonly<{
	meals: MealAggregate[];
	checkIns: MealCheckIn[];
	unreadable: UnreadableMealRecords;
}>;

export type MealCalendarRangeInstrumentation = (read: MealCalendarRangeRead) => void;

/** The first and last date `LocalDateSchema` accepts, as bounds for reading only real dates. */
const FIRST_DATE = '0000-01-01';
const LAST_DATE = '9999-12-31';

const decodeRange = ({ start, end }: MealCalendarRange): MealCalendarRange => {
	const decoded = {
		start: Schema.decodeUnknownSync(LocalDateSchema)(start),
		end: Schema.decodeUnknownSync(LocalDateSchema)(end)
	};
	if (decoded.end < decoded.start) {
		throw new RangeError('The meal calendar range must end on or after its start date.');
	}
	return decoded;
};

const queryHouseholdMealRangeRows = async (
	database: MaalDatabase,
	householdId: string,
	range: MealCalendarRange
) =>
	database.meals
		.where('[householdId+date]')
		.between([householdId, range.start], [householdId, range.end], true, true)
		.toArray();

/** A deleted record shows nothing, damaged or not, so readers drop it before decoding. */
const isUndeleted = (row: LocalAggregateRecord): boolean => !isDeletedRow(row);

/**
 * Decodes live, undeleted meals as readers show them: a recipe-following meal as the version it
 * resolves to. The reads inside a live query make it re-run when a version, pin, or timezone changes.
 * A meal whose version is not on this device yet is left out until it arrives (spec §5.3). A damaged
 * record is left out too, and reported.
 */
const readMealRows = async (
	database: MaalDatabase,
	rows: readonly LocalAggregateRecord[]
): Promise<{ meals: MealAggregate[]; unreadable: UnreadableMealRecords }> => {
	const { decoded, damaged } = await decodeRowsInParts(StoredMealSchema, rows.filter(isUndeleted));
	const live = decoded.filter(
		(meal): meal is LiveMeal => isLiveMeal(meal) && meal.deletedAt === null
	);
	const resolution = await loadMealResolution(database, live);
	const resolved = await mapInParts(live, (meal) => resolveLocalMeal(meal, resolution));
	return {
		meals: resolved.filter((meal) => meal !== null),
		unreadable: {
			meals: damaged.map(({ id }) => id),
			checkIns: resolution.unreadableCheckInIds,
			recipes: resolution.unreadableRecipeIds
		}
	};
};

const readMealCheckIns = async (database: MaalDatabase, mealIds: ReadonlySet<string>) => {
	const rows =
		mealIds.size === 0
			? []
			: await database.mealCheckIns
					.where('mealId')
					.anyOf([...mealIds])
					.toArray();
	const { decoded, damaged } = await decodeRowsInParts(MealCheckInSchema, rows.filter(isUndeleted));
	return {
		checkIns: decoded.filter(({ deletedAt, mealId }) => deletedAt === null && mealId !== null),
		unreadableIds: damaged.map(({ id }) => id),
		rowsRead: rows.length
	};
};

/** Meals with their check-ins, and everything damaged that either read left out. */
const readMealsWithCheckIns = async (
	database: MaalDatabase,
	rows: readonly LocalAggregateRecord[]
): Promise<MealCalendarRangeResult & { readonly checkInRowsRead: number }> => {
	const { meals, unreadable } = await readMealRows(database, rows);
	const { checkIns, unreadableIds, rowsRead } = await readMealCheckIns(
		database,
		new Set(meals.map(({ id }) => id))
	);
	return {
		meals,
		checkIns,
		// Resolving a recipe-following meal reads its check-ins as well, so the two lists overlap.
		unreadable: {
			...unreadable,
			checkIns: [...new Set([...unreadable.checkIns, ...unreadableIds])]
		},
		checkInRowsRead: rowsRead
	};
};

export const listHouseholdMealsInRange = async (
	database: MaalDatabase,
	householdId: string,
	range: MealCalendarRange
): Promise<MealAggregate[]> => {
	const rows = await queryHouseholdMealRangeRows(database, householdId, decodeRange(range));
	return (await readMealRows(database, rows)).meals;
};

export const listHouseholdMeals = async (
	database: MaalDatabase,
	householdId: string
): Promise<MealAggregate[]> => {
	const rows = await database.meals.where('householdId').equals(householdId).toArray();
	return (await readMealRows(database, rows)).meals;
};

/** Every undeleted meal of the household with its check-ins, whatever its date. */
export const readHouseholdMeals = async (
	database: MaalDatabase,
	householdId: string
): Promise<MealCalendarRangeResult> => {
	const rows = await database.meals.where('householdId').equals(householdId).toArray();
	const { meals, checkIns, unreadable } = await readMealsWithCheckIns(database, rows);
	return { meals, checkIns, unreadable };
};

export const readMealCalendarRange = async (
	database: MaalDatabase,
	householdId: string,
	range: MealCalendarRange,
	onRead?: MealCalendarRangeInstrumentation
): Promise<MealCalendarRangeResult> => {
	const decodedRange = decodeRange(range);
	const mealRows = await queryHouseholdMealRangeRows(database, householdId, decodedRange);
	const { checkInRowsRead, ...result } = await readMealsWithCheckIns(database, mealRows);
	onRead?.({
		householdId,
		...decodedRange,
		mealIndex: '[householdId+date]',
		mealRowsRead: mealRows.length,
		checkInIndex: 'mealId',
		checkInRowsRead
	});
	return result;
};

export const liveMealCalendarRange = (
	database: MaalDatabase,
	householdId: string,
	range: MealCalendarRange,
	onRead?: MealCalendarRangeInstrumentation
) => liveQuery(() => readMealCalendarRange(database, householdId, range, onRead));

/**
 * Reads the household meal pool: every member's undated, non-deleted meals plus their check-ins.
 * IndexedDB leaves null dates out of `[householdId+date]`, so this diffs that index's keys
 * against the `householdId` index and loads only the undated rows. A meal whose date is damaged
 * falls outside every calendar range, so it is read, and reported, here.
 */
export const readMealPool = async (
	database: MaalDatabase,
	householdId: string
): Promise<MealCalendarRangeResult> => {
	const [householdKeys, datedKeys] = await Promise.all([
		database.meals.where('householdId').equals(householdId).primaryKeys(),
		database.meals
			.where('[householdId+date]')
			.between([householdId, FIRST_DATE], [householdId, LAST_DATE], true, true)
			.primaryKeys()
	]);
	const dated = new Set(datedKeys);
	const undatedKeys = householdKeys.filter((key) => !dated.has(key));
	const rows = await database.meals.bulkGet(undatedKeys);
	const { meals, checkIns, unreadable } = await readMealsWithCheckIns(
		database,
		rows.filter((row) => row !== undefined)
	);
	return { meals, checkIns, unreadable };
};

export const liveMealPool = (database: MaalDatabase, householdId: string) =>
	liveQuery(() => readMealPool(database, householdId));
