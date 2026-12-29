/** What a tap on the list saves, read back the way the list reads it. */
import 'fake-indexeddb/auto';

import Dexie from 'dexie';
import { uuidv7 } from 'uuidv7';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import {
	buyRow,
	chooseForRow,
	newItem,
	pantryAddition,
	pantryChange,
	saveGroceries,
	unbuyRow
} from '$lib/client/groceries/index.js';
import { openMaalDatabase, type MaalDatabase } from '$lib/client/local/database.js';
import {
	groceryRows,
	type GroceryRow,
	type PlannedIngredient,
	type PlannedMeal
} from '$lib/domain/groceries/list.js';
import { householdPermissionValues } from '$lib/domain/household/contracts.js';
import { GroceryActions } from '$lib/groceries/actions.svelte.js';
import { emptyTaxonomyPreferences } from '$lib/taxonomy/empty-preferences.js';

import { range, today } from '../fixtures/grocery-list.js';

const unit = (baseUnitId: string) => ({ baseUnitId, toBaseFactor: 1, toBaseOffset: 0 });
/** Nothing links a can of rice to a weight. */
const measures = {
	...emptyTaxonomyPreferences('en-GB'),
	units: { grams: unit('grams'), cans: unit('cans') }
};

let database: MaalDatabase;
let context: { authSlotId: string; householdId: string; originDeviceId: string };
/** The foods that became another one, on the device that reads the list. */
let merged: Record<string, string>;

beforeEach(async () => {
	merged = {};
	vi.useFakeTimers({ now: new Date(`${today}T08:00:00.000Z`), toFake: ['Date'] });
	database = await openMaalDatabase(`taps-${crypto.randomUUID()}`);
	context = {
		authSlotId: 'slot',
		householdId: 'home',
		originDeviceId: String((await database.meta.get('deviceId'))!.value)
	};
	const started = '2026-08-01T08:00:00.000Z';
	await database.authSlots.put({
		authSlotId: 'slot',
		profileId: uuidv7(),
		workosUserId: 'user_alice',
		sessionState: 'authenticated',
		lastRefreshedAt: started,
		lastVerifiedAt: started,
		nextRetryAt: null,
		retryCount: 0
	});
	await database.memberships.put({
		membershipId: 'membership_alice',
		householdId: 'home',
		workosUserId: 'user_alice',
		roleSlug: 'admin',
		permissions: householdPermissionValues,
		status: 'active',
		directoryManaged: false,
		workosCreatedAt: started,
		lastVerifiedAt: started,
		updatedAt: started,
		detachedAt: null,
		denialCode: null,
		source: 'workos'
	});
});
afterEach(async () => {
	vi.useRealTimers();
	database.close();
	await Dexie.delete(database.name);
});

const rice = (quantity: number, unitId: string): PlannedIngredient => ({
	foodId: 'rice',
	label: 'rice',
	quantity,
	unitId,
	unitLabel: null
});
const meal = (...ingredients: PlannedIngredient[]): PlannedMeal => ({
	id: uuidv7(),
	title: 'Dinner',
	date: today,
	cookedAt: null,
	scale: 1,
	ingredients
});

/** The one row about rice. Every read is an hour later, so each tap has a time of its own. */
const riceRow = async (meals: readonly PlannedMeal[]): Promise<GroceryRow | undefined> => {
	vi.setSystemTime(Date.now() + 3_600_000);
	return groceryRows({
		today,
		range,
		meals,
		marks: await database.groceryMarks.toArray(),
		items: await database.groceryItems.toArray(),
		pantry: await database.pantryItems.toArray(),
		droppedMeals: new Map(),
		measures,
		mergedFoods: merged,
		dateOf: (instant) => instant.slice(0, 10)
	})[0];
};
const describeRice = async (meals: readonly PlannedMeal[]): Promise<string> => {
	const row = await riceRow(meals);
	return row
		? [row.status, ...row.amounts.map(({ quantity, unitId }) => `${quantity} ${unitId}`)].join(' ')
		: 'nothing';
};
/** One moment for everything a tap saves, as on the page. */
const tapAt = () => ({
	...context,
	occurredAt: new Date().toISOString() as `${string}Z`
});
const buy = async (meals: readonly PlannedMeal[]) => {
	const row = (await riceRow(meals))!;
	const at = tapAt();
	await saveGroceries(database, at, await buyRow(database, at, row));
};
const unbuy = async (meals: readonly PlannedMeal[]) => {
	const row = (await riceRow(meals))!;
	const at = tapAt();
	await saveGroceries(database, at, await unbuyRow(database, at, row));
};
const choose = async (meals: readonly PlannedMeal[], action: 'home' | 'list' | 'removed') => {
	const row = (await riceRow(meals))!;
	const at = tapAt();
	await saveGroceries(database, at, await chooseForRow(database, at, row, action));
};
const note = async (patch: Parameters<typeof pantryChange>[3]) => {
	const at = tapAt();
	await saveGroceries(database, at, [await pantryChange(database, at, 'rice', patch)]);
};
const count = (quantity: number) =>
	note({ status: 'have', quantity, unitId: 'grams', countedAt: tapAt().occurredAt });

test('buying what a recipe asks for since keeps what was bought before', async () => {
	const dinner = meal(rice(300, 'grams'));
	await buy([dinner]);
	const changed = [{ ...dinner, ingredients: [rice(300, 'grams'), rice(2, 'cans')] }];
	expect(await describeRice(changed)).toBe('list 2 cans');
	await buy(changed);
	expect(await describeRice(changed)).toBe('bought 300 grams 2 cans');
});

test('buying the rest for more guests adds up to the whole amount', async () => {
	const dinner = meal(rice(300, 'grams'));
	await buy([dinner]);
	const forMore = [{ ...dinner, scale: 2 }];
	expect(await describeRice(forMore)).toBe('list 300 grams');
	await buy(forMore);
	expect(await describeRice(forMore)).toBe('bought 600 grams');
});

test.each([
	['before its food was known', null, {}],
	['before its food was merged into another', 'basmati', { basmati: 'rice' }]
])(
	'two phones that tick the same food, one %s, bought it once',
	async (_name, foodId, mergedFoods) => {
		const linked = meal(rice(400, 'grams'));
		const earlier = { ...linked, ingredients: [{ ...rice(400, 'grams'), foodId }] };
		const onOnePhone = (await riceRow([earlier]))!;
		const onAnother = (await riceRow([linked]))!;
		for (const row of [onOnePhone, onAnother]) {
			const at = tapAt();
			await saveGroceries(database, at, await buyRow(database, at, row));
		}
		merged = mergedFoods;
		await expect(database.groceryMarks.count()).resolves.toBe(2);
		expect(await describeRice([linked])).toBe('bought 400 grams');

		const forMore = [{ ...linked, scale: 2 }];
		expect(await describeRice(forMore)).toBe('list 400 grams');
		await buy(forMore);
		expect(await describeRice(forMore)).toBe('bought 800 grams');
	}
);

test('an answer about one unit leaves the answer about another as it is', async () => {
	const dinner = meal(rice(300, 'grams'));
	await note({});
	await choose([dinner], 'home');
	const changed = [{ ...dinner, ingredients: [rice(300, 'grams'), rice(2, 'cans')] }];
	expect(await describeRice(changed)).toBe('question 300 grams 2 cans');
	await choose(changed, 'list');
	expect(await describeRice(changed)).toBe('list 2 cans');
});

test('"yes" is about what was asked, not about what is known to be missing', async () => {
	const meals = [meal(rice(400, 'grams')), meal(rice(1, 'cans'))];
	await count(200);
	expect(await describeRice(meals)).toBe('question 1 cans');
	await choose(meals, 'home');
	expect(await describeRice(meals)).toBe('list 200 grams');
});

test('a new count says more than a "yes" from before it', async () => {
	const meals = [meal(rice(500, 'grams'))];
	await note({});
	await choose(meals, 'home');
	expect(await describeRice(meals)).toBe('home 500 grams');
	await count(100);
	expect(await describeRice(meals)).toBe('list 400 grams');
});

test('buying the rest of a food that runs low keeps the amount these days count on', async () => {
	const meals = [meal(rice(500, 'grams'))];
	await count(200);
	await note({ status: 'low' });
	expect(await describeRice(meals)).toBe('list 300 grams');
	await buy(meals);
	expect(await describeRice(meals)).toBe('bought 300 grams');
	await expect(database.pantryItems.toArray()).resolves.toMatchObject([
		{ status: 'have', quantity: 200 }
	]);
});

test('unticking a meal’s food leaves an earlier purchase for the pantry alone', async () => {
	await note({ status: 'low' });
	await buy([]);
	const meals = [meal(rice(500, 'grams'))];
	await choose(meals, 'list');
	await buy(meals);
	await unbuy(meals);
	await expect(database.pantryItems.toArray()).resolves.toMatchObject([{ status: 'have' }]);
});

test('a count that no chosen day uses is forgotten once the food is bought', async () => {
	const meals = [meal(rice(500, 'grams'))];
	await choose(meals, 'removed');
	await count(200);
	await note({ status: 'low' });
	await buy(meals);
	await expect(database.pantryItems.toArray()).resolves.toMatchObject([
		{ status: 'have', quantity: null }
	]);
});

test('buying more after a backup was brought back counts what it says once', async () => {
	const dinner = meal(rice(300, 'grams'));
	await buy([dinner]);
	// A copy of a household gets new IDs.
	const [mark] = await database.groceryMarks.toArray();
	await database.groceryMarks.clear();
	await database.groceryMarks.put({ ...mark!, id: uuidv7() as typeof mark.id });
	await buy([{ ...dinner, scale: 2 }]);
	expect(await describeRice([{ ...dinner, scale: 3 }])).toBe('list 300 grams');
});

test('adding a food keeps its count, unless meals have used it up', async () => {
	await count(200);
	const add = async (inSight: Parameters<typeof pantryAddition>[3]) => {
		vi.setSystemTime(Date.now() + 3_600_000);
		const at = tapAt();
		await saveGroceries(database, at, [await pantryAddition(database, at, 'rice', inSight)]);
		return (await database.pantryItems.toArray())[0]!.quantity;
	};
	// Nobody knows yet what is in sight.
	expect(await add(null)).toBe(200);
	const [item] = await database.pantryItems.toArray();
	expect(await add([{ item: item!, quantity: 200, others: [] }])).toBe(200);
	expect(await add([])).toBeNull();
});

test('unticking a pantry purchase works beside food that was bought for a meal earlier', async () => {
	const meals = [meal(rice(500, 'grams'))];
	await buy(meals);
	await note({ status: 'low' });
	await buy(meals);
	await unbuy(meals);
	await expect(database.pantryItems.toArray()).resolves.toMatchObject([{ status: 'low' }]);
});

const failed = vi.fn();
const openPage = () =>
	new GroceryActions(
		async () => ({ database, context }),
		() => null,
		failed
	);

test('a tick right after "add to list" counts, before the list is read again', async () => {
	const meals = [meal(rice(500, 'grams'))];
	await note({});
	const actions = openPage();
	const asked = (await riceRow(meals))!;
	expect(asked.status).toBe('question');
	void actions.run(asked, 'list');
	await actions.run(actions.withTaps([asked])[0]!, 'buy');
	expect(await describeRice(meals)).toBe('bought 500 grams');
});

test('unticking a refill that a housemate moved since keeps what was bought for a meal', async () => {
	const meals = [meal(rice(500, 'grams'))];
	await buy(meals);
	await note({ status: 'low' });
	const actions = openPage();
	await actions.run((await riceRow(meals))!, 'buy');
	await riceRow(meals);
	await note({ place: 'fridge' });
	await actions.run((await riceRow(meals))!, 'unbuy');
	expect(await describeRice(meals)).toBe('bought 500 grams');
});

test('"add to list" brings back what someone added, also after a housemate moved the food', async () => {
	const meals = [meal(rice(500, 'grams'))];
	const at = tapAt();
	await saveGroceries(database, at, [
		newItem({ label: 'rice', foodId: 'rice', quantity: 100, unitId: 'grams' })
	]);
	const actions = openPage();
	await actions.run((await riceRow(meals))!, 'home');
	await riceRow(meals);
	await note({ place: 'fridge' });
	await actions.run((await riceRow(meals))!, 'list');
	expect(await describeRice(meals)).toBe('list 600 grams');
});

test('unticking on a page that stays open leaves what a housemate said since', async () => {
	const actions = openPage();
	await note({ status: 'low' });
	const low = (await riceRow([]))!;
	await actions.run(low, 'buy');
	await actions.run({ ...low, status: 'bought' }, 'unbuy');
	await expect(database.pantryItems.toArray()).resolves.toMatchObject([{ status: 'low' }]);

	await actions.run((await riceRow([]))!, 'buy');
	await riceRow([]);
	await count(750);
	await actions.run((await riceRow([]))!, 'unbuy');
	await expect(database.pantryItems.toArray()).resolves.toMatchObject([
		{ status: 'have', quantity: 750 }
	]);
	expect(failed).not.toHaveBeenCalled();
});

test('unticking what filled the pantry makes it run low again', async () => {
	await note({ status: 'low' });
	const meals = [meal(rice(500, 'grams'))];
	await buy(meals);
	await unbuy(meals);
	await expect(database.pantryItems.toArray()).resolves.toMatchObject([
		{ status: 'low', boughtAt: null }
	]);
	expect(await describeRice(meals)).toBe('list 500 grams');
});
