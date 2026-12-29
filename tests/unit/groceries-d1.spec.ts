import 'fake-indexeddb/auto';

import type Stripe from 'stripe';
import { beforeEach, describe, expect, test, vi } from 'vitest';

import {
	buyRow,
	chooseForRow,
	keepLeftOver,
	newItem,
	pantryChange,
	saveGroceries,
	unbuyRow,
	type GroceryChange
} from '$lib/client/groceries/index.js';
import { deleteMeal, planRecipeAsMeal, updateMealSchedule } from '$lib/client/meals/index.js';
import { submitCatalogRow } from '$lib/client/taxonomy/commands.js';
import type { GroceryRow } from '$lib/domain/groceries/list.js';
import { BillingRepository, purgeExpiredHouseholds } from '$lib/server/billing/index.js';
import { forgetSubmitterStatements, readHouseholdCatalog } from '$lib/server/sync/catalog.js';

import { describeList, listOf, today } from '../fixtures/grocery-list.js';
import {
	alice,
	bob,
	d1,
	editRecipe,
	householdId,
	openDevice,
	saveRecipe,
	type Device
} from './meal-recipe-test-helpers.js';

/** The tick on a list is dated by the clock, and so is what counts as bought today. */
beforeEach(() => {
	vi.useFakeTimers({ now: new Date(`${today}T10:00:00.000Z`), toFake: ['Date'] });
	return () => vi.useRealTimers();
});

const list = (device: Device) => describeList(device.database, householdId);
const onlyRow = async (device: Device): Promise<GroceryRow> => {
	const rows = await listOf(device.database, householdId);
	expect(rows).toHaveLength(1);
	return rows[0]!;
};
const save = async (device: Device, changes: GroceryChange[] | Promise<GroceryChange[]>) =>
	saveGroceries(device.database, device.context, await changes);
const buy = async (device: Device) =>
	save(device, buyRow(device.database, device.context, await onlyRow(device)));

/** Alice and Bob with the same plan: soup for two, which takes 800 g of tomatoes. */
const twoDevices = async () => {
	const phone = await openDevice(alice);
	const recipe = await saveRecipe(phone);
	const meal = await planRecipeAsMeal(phone.database, phone.context, recipe.id, { date: today });
	const tablet = await openDevice(bob);
	await phone.sync();
	await tablet.sync();
	return { phone, tablet, meal, recipe };
};
const stored = async (table: string) =>
	(await d1.prepare(`SELECT * FROM ${table}`).all<Record<string, unknown>>()).results;

describe('two people shopping without a signal', () => {
	test('one item that both tick is one record, and counts once', async () => {
		const { phone, tablet } = await twoDevices();
		await buy(phone);
		await buy(tablet);
		for (const device of [phone, tablet, phone]) await device.sync();

		await expect(stored('grocery_marks')).resolves.toMatchObject([
			{ action: 'bought', quantity: 800, unit_id: 'grams' }
		]);
		for (const device of [phone, tablet]) {
			await expect(list(device)).resolves.toEqual(['bought tomatoes 800 grams']);
		}
	});

	test('a tick survives an answer that someone else gives about the same food', async () => {
		const { phone, tablet } = await twoDevices();
		await save(phone, buyRow(phone.database, phone.context, await onlyRow(phone)));
		await save(
			tablet,
			chooseForRow(tablet.database, tablet.context, await onlyRow(tablet), 'removed')
		);
		for (const device of [phone, tablet, phone]) await device.sync();

		for (const device of [phone, tablet]) {
			await expect(list(device)).resolves.toEqual(['bought tomatoes 800 grams']);
		}
	});

	test('a tick made hours ago still counts after someone took an earlier one back', async () => {
		const { phone, tablet } = await twoDevices();
		await buy(phone);
		await phone.sync();
		await save(phone, unbuyRow(phone.database, phone.context, await onlyRow(phone)));
		await phone.sync();
		await tablet.sync();
		await buy(tablet);
		// Longer than the household keeps an edit apart from a deletion.
		vi.setSystemTime(new Date(`${today}T20:00:00.000Z`));
		for (const device of [tablet, phone]) await device.sync();

		await expect(list(phone)).resolves.toEqual(['bought tomatoes 800 grams']);
	});

	test('what is bought for a meal that someone else drops stays in sight', async () => {
		const { phone, tablet, meal } = await twoDevices();
		await buy(phone);
		await deleteMeal(tablet.database, tablet.context, meal.id);
		for (const device of [phone, tablet, phone]) await device.sync();

		for (const device of [phone, tablet]) {
			await expect(list(device)).resolves.toEqual(['bought tomatoes 800 grams without a meal']);
		}
	});

	test('a food that both note at home is one record, with the amount that arrives last', async () => {
		const { phone, tablet } = await twoDevices();
		for (const [device, quantity] of [
			[phone, 100],
			[tablet, 300]
		] as const) {
			await save(device, [
				await pantryChange(device.database, device.context, 'tomato', {
					quantity,
					unitId: 'grams',
					countedAt: new Date().toISOString() as `${string}Z`
				})
			]);
		}
		for (const device of [phone, tablet, phone]) await device.sync();

		await expect(stored('pantry_items')).resolves.toMatchObject([{ quantity: 300 }]);
		for (const device of [phone, tablet]) {
			await expect(list(device)).resolves.toEqual(['list tomatoes 500 grams']);
		}
	});
});

test('a meal that is scaled and moved after shopping asks only for what is missing', async () => {
	const { phone, meal, recipe } = await twoDevices();
	// Now 1 kg of tomatoes for two.
	await editRecipe(phone, recipe.id, 'Sunday soup');
	const schedule = (date: string, plannedYield: number) =>
		updateMealSchedule(phone.database, phone.context, meal.id, {
			date,
			time: null,
			sortOrder: null,
			plannedYield
		});
	await schedule(today, 2);
	await buy(phone);
	await expect(list(phone)).resolves.toEqual(['bought tomatoes 1000 grams']);

	await schedule('2027-01-02', 3);
	await expect(list(phone)).resolves.toEqual(['list tomatoes 500 grams']);
	await buy(phone);
	await expect(list(phone)).resolves.toEqual(['bought tomatoes 1500 grams']);
});

test('what is left of a pack is an amount at home, and food without a meal can become one', async () => {
	const { phone, meal } = await twoDevices();
	await buy(phone);
	await deleteMeal(phone.database, phone.context, meal.id);
	const row = await onlyRow(phone);
	await save(
		phone,
		keepLeftOver(
			phone.database,
			phone.context,
			{ ...row, foodId: row.foodId! },
			{
				quantity: 0.5,
				unitId: 'kilograms'
			}
		)
	);
	await expect(list(phone)).resolves.toEqual([]);
	await expect(phone.database.pantryItems.toArray()).resolves.toMatchObject([
		{ foodId: 'tomato', place: 'fridge', quantity: 0.5, unitId: 'kilograms' }
	]);
});

/** A food of Bob's in review that only the household's grocery records use. */
const bobsFoodAtHome = async () => {
	const { phone, tablet } = await twoDevices();
	const food = await submitCatalogRow({ ...tablet.context, database: tablet.database }, 'food', {
		submittedByUserId: bob.userId,
		defaultMeasureUnitId: null,
		defaultMeasureBaseUnitId: null,
		mergedIntoId: null
	});
	await tablet.sync();
	await phone.sync();
	await save(phone, [
		await pantryChange(phone.database, phone.context, food.id, { status: 'low' })
	]);
	await phone.sync();
	return food.id;
};

test('a food in review stays with the household that has it at home when its submitter leaves', async () => {
	const foodId = await bobsFoodAtHome();
	await d1
		.prepare("UPDATE household_memberships SET status = 'revoked' WHERE workos_user_id = ?")
		.bind(bob.userId)
		.run();
	const kept = async () =>
		(await readHouseholdCatalog(d1, householdId)).map(({ entityId }) => entityId);
	await expect(kept()).resolves.toContain(foodId);

	await d1.batch(forgetSubmitterStatements(d1, bob.userId));
	await expect(kept()).resolves.toContain(foodId);
});

test('deleting a household for good takes its grocery list and pantry along', async () => {
	const { phone } = await twoDevices();
	await buy(phone);
	await save(phone, [
		newItem({ label: 'Kitchen paper' }),
		await pantryChange(phone.database, phone.context, 'rice', {})
	]);
	await phone.sync();
	const count = async () =>
		(await Promise.all(['grocery_marks', 'grocery_items', 'pantry_items'].map(stored))).map(
			({ length }) => length
		);
	await expect(count()).resolves.toEqual([1, 1, 1]);
	await d1
		.prepare(
			`INSERT INTO household_deletion_requests
			 (household_id, requester_user_id, state, refunded_amount_minor, requested_at,
			  recoverable_until, updated_at) VALUES (?, ?, 'recoverable', 200, ?, ?, ?)`
		)
		.bind(
			householdId,
			alice.userId,
			'2026-10-01T00:00:00.000Z',
			'2026-11-01T00:00:00.000Z',
			'2026-10-01T00:00:00.000Z'
		)
		.run();
	const purge = () =>
		purgeExpiredHouseholds({
			repository: new BillingRepository(d1),
			stripe: {} as Stripe,
			now: `${today}T12:00:00.000Z`,
			// A few rows at a time, so nothing goes unnoticed along with its household.
			rowBatchSize: 5,
			deleteWorkOSOrganization: async () => undefined
		});
	const left: number[][] = [];
	while ((await purge()).pending.length > 0 && left.length < 50) left.push(await count());

	// The rows go before the household itself, in the limited batches of a purge.
	expect(left.at(-1)).toEqual([0, 0, 0]);
	await expect(stored('households')).resolves.toEqual([]);
});
