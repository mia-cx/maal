import Dexie from 'dexie';
import { uuidv7 } from 'uuidv7';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';

import { newItem, pantryChange, saveGroceries } from '$lib/client/groceries/index.js';
import { clearBrowserDatabasePromises, getBrowserDatabase } from '$lib/client/local/browser.js';
import { catalogReady, type MaalDatabase } from '$lib/client/local/database.js';
import { activeHouseholdKey } from '$lib/client/local/profiles.js';
import { planRecipeAsMeal } from '$lib/client/meals/index.js';
import { createRecipeFromEditor } from '$lib/client/recipes/commands.js';
import { addDays, dateKey } from '$lib/components/dashboard/schedule-date.js';
import {
	householdPermissionValues,
	type HouseholdPermission
} from '$lib/domain/household/contracts.js';
import GroceriesPage from '../../src/routes/(app)/groceries/+page.svelte';
import PantryPage from '../../src/routes/(app)/pantry/+page.svelte';
import '../../src/routes/layout.css';

const timestamp = '2026-08-22T09:00:00.000Z' as const;
const today = new Date();
const inDays = (days: number) => dateKey(addDays(today, days));
let database: MaalDatabase;
let context: { authSlotId: string; householdId: string; originDeviceId: string };

const setUp = async (permissions: readonly HouseholdPermission[] = householdPermissionValues) => {
	const profileId = uuidv7();
	database = await getBrowserDatabase();
	await catalogReady(database);
	await database.profiles.put({
		profileId,
		workosUserId: 'user_alice',
		displayName: 'Alice',
		email: null,
		profilePictureUrl: null,
		locale: 'en-GB',
		timezone: null,
		pinSalt: null,
		pinVerifier: null,
		lockPolicy: 'none',
		lastUsedAt: timestamp,
		authState: 'authenticated'
	});
	await database.authSlots.put({
		authSlotId: 'slot-alice',
		profileId,
		workosUserId: 'user_alice',
		sessionState: 'authenticated',
		lastRefreshedAt: timestamp,
		lastVerifiedAt: timestamp,
		nextRetryAt: null,
		retryCount: 0
	});
	await database.households.put({
		householdId: 'org_family',
		name: 'Family',
		locale: 'en-GB',
		timezone: null,
		weekStartsOn: 1,
		defaultPlannedYield: 4,
		preferredDinnerTime: null,
		stalenessThresholdMinutes: 180,
		createdByUserId: 'user_alice',
		deletionState: 'active',
		localOnly: false,
		schemaVersion: 1,
		revision: 1,
		createdAt: timestamp,
		updatedAt: timestamp,
		deletedAt: null,
		conflictClocks: {}
	});
	const membership = {
		membershipId: 'membership-family',
		householdId: 'org_family',
		workosUserId: 'user_alice',
		roleSlug: 'member' as const,
		permissions: householdPermissionValues as readonly HouseholdPermission[],
		status: 'active' as const,
		directoryManaged: false,
		workosCreatedAt: timestamp,
		lastVerifiedAt: timestamp,
		updatedAt: timestamp,
		detachedAt: null,
		denialCode: null,
		source: 'workos' as const
	};
	await database.memberships.put(membership);
	await database.uiState.bulkPut([
		{ key: 'activeProfileId', value: profileId },
		{ key: activeHouseholdKey(profileId), value: 'org_family' }
	]);
	context = {
		authSlotId: 'slot-alice',
		householdId: 'org_family',
		originDeviceId: String((await database.meta.get('deviceId'))!.value)
	};
	// Always shops for ten days, so the tests don't depend on the weekday they run on.
	await database.uiState.put({
		key: `groceries:${profileId}:org_family`,
		value: { start: inDays(0), end: inDays(9) }
	});
	return {
		profileId,
		/** From here on, with only `permissions`. */
		becomeReader: () => database.memberships.put({ ...membership, permissions })
	};
};

const plan = async (title: string, days: number, lines: readonly [string, string, string][]) => {
	const recipe = await createRecipeFromEditor(
		database,
		{ ...context, ownerUserId: 'user_alice' },
		{
			title,
			description: null,
			imageUrl: null,
			sourceUrl: null,
			sourceSiteName: null,
			sourceAuthorName: null,
			sourcePublisherName: null,
			sourceIsBasedOnUrl: null,
			prepTimeMinutes: null,
			cookTimeMinutes: null,
			yield: 4,
			instructions: [],
			ingredients: lines.map(([amount, unit, item]) => ({
				id: null,
				amount,
				unit,
				item,
				// One of the few foods that these tests install.
				...(item === 'tomatoes' ? { foodId: 'tomato' } : {})
			}))
		}
	);
	return planRecipeAsMeal(database, { ...context, reporterUserId: 'user_alice' }, recipe.id, {
		date: inDays(days),
		plannedYield: 4
	});
};

beforeEach(async () => {
	await page.viewport(360, 740);
});
afterEach(async () => {
	vi.restoreAllMocks();
	database.close();
	await Dexie.delete(database.name);
	clearBrowserDatabasePromises();
});

const topOf = (text: string) =>
	page.getByText(text, { exact: true }).element().getBoundingClientRect().top;
const box = (name: RegExp) => page.getByRole('checkbox', { name });

test('a tick answers at once, moves nothing, and is there the next time', async () => {
	await setUp();
	await plan('Curry', 1, [
		['2', '', 'apricots'],
		['3', '', 'beetroots'],
		['1', '', 'cabbage']
	]);
	const opened = await render(GroceriesPage);
	await expect.element(box(/Apricots/)).toBeVisible();
	const before = ['Beetroots', 'Cabbage'].map(topOf);

	await box(/Apricots/).click();
	expect(box(/Apricots/).element()).toBeChecked();
	await expect.poll(() => database.groceryMarks.count()).toBe(1);
	expect(['Beetroots', 'Cabbage'].map(topOf)).toEqual(before);

	// Only the next time does it stand with what was bought.
	await opened.unmount();
	await render(GroceriesPage);
	await expect.element(page.getByRole('heading', { name: 'Bought' })).toBeVisible();
	expect(topOf('Apricots')).toBeGreaterThan(topOf('Cabbage'));
	await box(/Apricots/).click();
	await expect.poll(async () => (await database.groceryMarks.toArray())[0]?.action).toBe('undone');
});

test('asks about a food at home where it would stand, and only once', async () => {
	await setUp();
	await plan('Soup', 1, [['3', '', 'tomatoes']]);
	await plan('Stew', 1, [['1', '', 'turnip']]);
	await saveGroceries(database, context, [await pantryChange(database, context, 'tomato', {})]);
	const opened = await render(GroceriesPage);
	await expect.element(page.getByText(/^Got 3 tomatoes at home\? It’s for/)).toBeVisible();
	const below = topOf('Turnip');

	await page.getByRole('button', { name: 'Yes' }).click();
	await expect.element(page.getByRole('button', { name: 'Add to list' })).toBeVisible();
	expect(topOf('Turnip')).toBe(below);
	await expect.poll(() => database.groceryMarks.count()).toBe(1);

	await opened.unmount();
	await render(GroceriesPage);
	await expect.element(page.getByRole('heading', { name: 'At home' })).toBeVisible();
	await expect.element(page.getByText(/^Got/)).not.toBeInTheDocument();
	await page.getByRole('button', { name: 'Add to list' }).click();
	await expect.element(box(/Tomatoes/)).toBeVisible();
	await expect.element(page.getByText('On the list')).toBeVisible();
});

test('something someone types is on the list, and in the text they share', async () => {
	await setUp();
	await plan('Stew', 2, [['200', 'g', 'swede']]);
	const shared = vi.fn(async () => undefined);
	vi.stubGlobal(
		'navigator',
		new Proxy(navigator, {
			get: (target, key) => {
				if (key === 'share') return shared;
				const value = Reflect.get(target, key);
				return typeof value === 'function' ? value.bind(target) : value;
			}
		})
	);
	await render(GroceriesPage);
	await page.getByRole('textbox', { name: 'Add an item' }).fill('Kitchen paper');
	await userEvent.keyboard('{Enter}');
	await expect.element(box(/Kitchen paper/)).toBeVisible();
	await expect.element(page.getByRole('textbox', { name: 'Add an item' })).toHaveValue('');

	await page.getByRole('button', { name: 'Share list' }).click();
	expect(shared).toHaveBeenCalledWith({ text: '200 g swede\nKitchen paper' });
	vi.unstubAllGlobals();
});

test('what someone removed in one household never shows in another', async () => {
	const { profileId } = await setUp();
	const household = (await database.households.get('org_family'))!;
	const membership = (await database.memberships.get('membership-family'))!;
	await database.households.put({ ...household, householdId: 'org_friends', name: 'Friends' });
	await database.memberships.put({
		...membership,
		membershipId: 'membership-friends',
		householdId: 'org_friends'
	});
	await saveGroceries(database, context, [newItem({ label: 'Kitchen paper' })]);
	await render(GroceriesPage);
	await page.getByRole('button', { name: 'Options for Kitchen paper' }).click();
	await page.getByRole('menuitem', { name: 'Remove' }).click();
	await expect.element(page.getByRole('button', { name: 'Add to list' })).toBeVisible();

	await database.uiState.put({ key: activeHouseholdKey(profileId), value: 'org_friends' });
	await expect.element(page.getByText('Nothing to buy for these days')).toBeVisible();
	await expect.element(page.getByText('Kitchen paper')).not.toBeInTheDocument();
});

test('someone who may only read the plan sees the list and changes nothing', async () => {
	const { becomeReader } = await setUp(['meals:read']);
	await plan('Stew', 2, [['200', 'g', 'swede']]);
	await becomeReader();
	await render(GroceriesPage);
	await expect.element(box(/Swede/)).toBeDisabled();
	await expect.element(page.getByRole('textbox')).not.toBeInTheDocument();
	await expect.element(page.getByRole('button', { name: /Options for/ })).not.toBeInTheDocument();
});

test('one tap puts a food that runs low on the list, and buying it brings it back', async () => {
	await setUp();
	await saveGroceries(database, context, [await pantryChange(database, context, 'tomato', {})]);
	const pantry = await render(PantryPage);
	const mark = page.getByRole('button', { name: 'tomatoes: Mark as low' });
	const low = page.getByRole('button', { name: 'tomatoes: Running low' });
	await expect.element(mark).toBeVisible();
	const { width } = mark.element().getBoundingClientRect();
	await mark.click();
	await expect.element(low).toBeVisible();
	expect(low.element().getBoundingClientRect().width).toBe(width);
	await pantry.unmount();

	const list = await render(GroceriesPage);
	await box(/Tomatoes/).click();
	await expect.poll(async () => (await database.pantryItems.toArray())[0]?.status).toBe('have');
	await list.unmount();

	await render(PantryPage);
	await expect.element(mark).toBeVisible();
});

test('a food that was used up can come back to the pantry', async () => {
	await setUp();
	await plan('Soup', -1, [['3', '', 'tomatoes']]);
	const counted = { quantity: 3, unitId: 'each' };
	await saveGroceries(database, context, [
		await pantryChange(database, context, 'tomato', {
			...counted,
			countedAt: new Date(Date.now() - 3 * 86_400_000).toISOString() as `${string}Z`
		})
	]);
	await render(PantryPage);
	await expect.element(page.getByText('What do you have at home?')).toBeVisible();
	await page.getByRole('button', { name: 'Add a food' }).click();
	await page.getByRole('combobox').fill('tomato');
	await page
		.getByRole('option', { name: /tomato/i })
		.first()
		.click();
	await expect.element(page.getByRole('button', { name: 'tomatoes: Mark as low' })).toBeVisible();
});

test('what is left offers the recipes that use it, and they go on the plan', async () => {
	await setUp();
	await plan('Pasta sauce', 1, [['3', '', 'tomatoes']]);
	await plan('Stew', 1, [['200', 'g', 'swede']]);
	await saveGroceries(database, context, [
		await pantryChange(database, context, 'tomato', {
			quantity: 500,
			unitId: 'grams',
			countedAt: new Date().toISOString() as `${string}Z`
		})
	]);
	await render(PantryPage);
	await expect.element(page.getByText('500 g left')).toBeVisible();
	await page.getByRole('button', { name: 'Recipes with tomatoes' }).click();
	await expect.element(page.getByText('Pasta sauce')).toBeVisible();
	await expect.element(page.getByText('Stew')).not.toBeInTheDocument();
	await page.getByRole('button', { name: 'Add to plan: Pasta sauce' }).click();
	await expect.poll(() => database.meals.filter(({ date }) => date === null).count()).toBe(1);
});
