import 'fake-indexeddb/auto';

import Dexie from 'dexie';
import { uuidv7 } from 'uuidv7';
import { afterEach, describe, expect, test, vi } from 'vitest';

import { openMaalDatabase, type MaalDatabase } from '$lib/client/local/database.js';
import {
	liveOwnCookTimes,
	mealAggregateToScheduleMeal,
	planRecipeAsMeal,
	readMealCalendarRange,
	readOwnCookTimes,
	saveMealCheckIn,
	updateMealHeader,
	updateMealSchedule,
	type MealCommandContext
} from '$lib/client/meals/index.js';
import { createRecipeFromEditor } from '$lib/client/recipes/commands.js';
import { cookMinutes, startCookingTime } from '$lib/components/dashboard/meal-time.js';
import { ownCookTimes } from '$lib/domain/meals/own-cook-time.js';

import { joinHousehold, signIn } from '../fixtures/local-member.js';

const databases: MaalDatabase[] = [];
const deviceId = uuidv7();

afterEach(async () => {
	for (const database of databases.splice(0)) {
		database.close();
		await Dexie.delete(database.name);
	}
});

const at = (day: number) => new Date(Date.UTC(2026, 0, day, 18)).toISOString() as `${string}Z`;
const dateOf = (day: number) => at(day).slice(0, 10) as `${number}-${number}-${number}`;

const cook = (day: number, householdId = 'org_family'): MealCommandContext => ({
	authSlotId: 'slot-alice',
	householdId,
	reporterUserId: 'user_alice',
	originDeviceId: deviceId,
	occurredAt: at(day)
});

const openKitchen = async () => {
	const database = await openMaalDatabase(`own-cook-times-${crypto.randomUUID()}`);
	databases.push(database);
	await signIn(database);
	await joinHousehold(database, 'org_family');
	await joinHousehold(database, 'org_other');
	const recipe = await createRecipeFromEditor(
		database,
		{ ...cook(1), ownerUserId: 'user_alice' },
		{
			title: 'Sunday soup',
			description: null,
			imageUrl: null,
			sourceUrl: null,
			sourceSiteName: null,
			sourceAuthorName: null,
			sourcePublisherName: null,
			sourceIsBasedOnUrl: null,
			prepTimeMinutes: 10,
			cookTimeMinutes: 25,
			yield: 2,
			ingredients: [{ id: null, amount: '1', unit: '', item: 'onion' }],
			instructions: [{ id: null, position: 1, text: 'Simmer.' }]
		}
	);
	/** Plans the recipe for a day and, with minutes, checks in on it. */
	const plan = async (day: number, minutes?: number | null, householdId = 'org_family') => {
		const meal = await planRecipeAsMeal(database, cook(1, householdId), recipe.id, {
			date: dateOf(day),
			time: '18:30'
		});
		if (minutes !== undefined) {
			await saveMealCheckIn(database, cook(day, householdId), meal.id, {
				status: 'cooked',
				verdict: 'repeat',
				cookTimeMinutes: minutes
			});
		}
		return meal;
	};
	/** The plan's card for one day, as the page makes it. */
	const card = async (day: number) => {
		const range = { start: dateOf(day), end: dateOf(day) };
		const { meals, ownContent } = await readMealCalendarRange(database, 'org_family', range);
		const times = await readOwnCookTimes(database, 'org_family');
		return mealAggregateToScheduleMeal(meals[0]!, { ownCookTimes: times, ownContent });
	};
	return { database, recipe, plan, card };
};

describe('how long a recipe takes a household', () => {
	const timeOf = (...minutes: (number | null)[]) => {
		const checkIns = minutes.map((cookTimeMinutes, index) => ({
			id: uuidv7(),
			mealId: `meal ${index}`,
			createdAt: at(index + 1),
			cookTimeMinutes
		}));
		const recipes = new Map(checkIns.map(({ mealId }) => [mealId, 'soup']));
		return ownCookTimes(recipes, checkIns.toReversed()).get('soup');
	};

	test.each([
		['no reported time', [null], undefined],
		['one', [40], 40],
		['the middle of two', [40, 45], 43],
		['one typo among good ones', [40, 400, 45], 45],
		['one lucky evening', [40, 5, 45, 50], 43],
		['only the last five', [200, 200, 200, 30, 32, 34, 36, 38], 34],
		['check-ins without a time in between', [30, null, null, 34, null, 32], 32]
	])('%s', (_name, minutes, expected) => {
		expect(timeOf(...minutes)).toBe(expected);
	});
});

describe('the plan', () => {
	test('counts back from the household’s own time, and says how long that is', async () => {
		const { database, recipe, plan, card } = await openKitchen();
		await plan(20);
		expect(startCookingTime(await card(20))).toBe('18:05');

		await plan(5, 45);
		const shown = await card(20);
		expect(cookMinutes(shown)).toBe(45);
		expect(startCookingTime(shown)).toBe('17:45');
		// Preparing is not in a check-in's time, so it stays what the recipe says, on its own.
		expect(shown).toMatchObject({ prepTimeMinutes: 10, cookTimeMinutes: 25 });
		await expect(database.recipes.get(recipe.id)).resolves.toMatchObject({ cookTimeMinutes: 25 });
	});

	test('keeps the time that someone gave the meal itself', async () => {
		const { database, plan, card } = await openKitchen();
		await plan(5, 45);
		const meal = await plan(20);
		await updateMealHeader(database, cook(6), meal.id, {
			title: 'Sunday soup',
			description: null,
			cookTimeMinutes: 60
		});

		expect(cookMinutes(await card(20))).toBe(60);
	});

	test('leaves out what another household takes, and what was deleted', async () => {
		const { database, recipe, plan } = await openKitchen();
		await plan(5, 45);
		await plan(6, 90, 'org_other');
		const gone = await plan(7, 120);
		await database.mealCheckIns
			.where('mealId')
			.equals(gone.id)
			.modify({ deletedAt: at(8) });
		// A damaged check-in never decides anything.
		const damaged = await plan(8, 200);
		await database.mealCheckIns
			.where('mealId')
			.equals(damaged.id)
			.modify({ createdAt: 'soon' as never });

		await expect(readOwnCookTimes(database, 'org_family')).resolves.toEqual(
			new Map([[recipe.id, 45]])
		);
		await expect(readOwnCookTimes(database, 'org_other')).resolves.toEqual(
			new Map([[recipe.id, 90]])
		);
	});

	test('changes right after a check-in, and reads nothing again when a meal moves', async () => {
		const { database, recipe, plan } = await openKitchen();
		const planned = await plan(20);
		const seen: (number | undefined)[] = [];
		const subscription = liveOwnCookTimes(database, 'org_family').subscribe((times) =>
			seen.push(times.get(recipe.id))
		);
		await vi.waitFor(() => expect(seen).toEqual([undefined]));

		await updateMealSchedule(database, cook(9), planned.id, {
			date: dateOf(21),
			time: '19:00',
			sortOrder: null
		});
		await new Promise((resolve) => setTimeout(resolve, 100));
		expect(seen).toEqual([undefined]);

		await plan(5, 45);
		await vi.waitFor(() => expect(seen.at(-1)).toBe(45));
		subscription.unsubscribe();
	});

	test('takes a few reads for years of check-ins, not one for each meal', async () => {
		const { database, plan } = await openKitchen();
		for (let day = 1; day <= 40; day += 1) await plan(day, 30);
		const reads = vi.fn();
		database.use({
			stack: 'dbcore',
			name: 'count reads',
			create: (core) => ({
				...core,
				table: (name) => {
					const table = core.table(name);
					const counted =
						<Input, Output>(read: (input: Input) => Output) =>
						(input: Input) => {
							reads(name);
							return read(input);
						};
					return {
						...table,
						get: counted(table.get),
						getMany: counted(table.getMany),
						query: counted(table.query),
						openCursor: counted(table.openCursor)
					};
				}
			})
		});
		database.close();
		await database.open();
		reads.mockClear();

		await readOwnCookTimes(database, 'org_family');

		expect(reads.mock.calls.map(([name]) => name)).toEqual(['mealCheckIns', 'meals']);
	});
});
