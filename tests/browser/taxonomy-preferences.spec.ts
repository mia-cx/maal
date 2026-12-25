import Dexie from 'dexie';
import { uuidv7 } from 'uuidv7';
import { afterEach, expect, test, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';

import { openMaalDatabase, type MaalDatabase } from '$lib/client/local/database.js';
import HouseholdTaxonomyPreferences from '$lib/components/household/household-taxonomy-preferences.svelte';
import '../../src/routes/layout.css';
import { joinHousehold, signIn } from '../fixtures/local-member.js';

const databases: MaalDatabase[] = [];

afterEach(async () => {
	for (const database of databases) database.close();
	await Promise.all(databases.map((database) => Dexie.delete(database.name)));
	databases.length = 0;
});

const openSettings = async ({ foodsArrive = true } = {}) => {
	const database = await openMaalDatabase(`taxonomy-browser-${crypto.randomUUID()}`, {
		waitForCatalog: foodsArrive
	});
	databases.push(database);
	await signIn(database);
	await joinHousehold(database, 'household_one');
	if (!foodsArrive) {
		vi.spyOn(database.foods, 'bulkPut').mockReturnValue(
			Dexie.Promise.resolve(new Promise(() => {}))
		);
	}
	const props = {
		database,
		authSlotId: 'slot-alice',
		originDeviceId: uuidv7(),
		workosUserId: 'user_alice',
		householdId: 'household_one',
		locale: 'en-US',
		canManageHousehold: true
	};
	return { database, props, screen: await render(HouseholdTaxonomyPreferences, props) };
};

test('names a gram in the weight field, and still shows it after a reload', async () => {
	const { database, props, screen } = await openSettings();

	await screen.getByTestId('weight-unit').getByRole('button').click();
	// "lb." already names pounds, so there is nothing to add.
	await page.getByPlaceholder('Search units').fill('lb.');
	await expect.element(page.getByRole('option', { name: 'lb', exact: true })).toBeVisible();
	await expect.element(page.getByText('Add “lb.”')).not.toBeInTheDocument();
	await page.getByPlaceholder('Search units').fill('house gram');
	await page.getByRole('option', { name: 'Add “house gram”' }).click();
	await screen.getByRole('button', { name: 'Save units and names' }).click();
	await expect.poll(async () => database.householdUnitDisplayPreferences.count()).toBe(3);

	await screen.unmount();
	const reloaded = await render(HouseholdTaxonomyPreferences, props);
	await expect
		.element(reloaded.getByTestId('weight-unit').getByRole('button'))
		.toHaveTextContent('house gram');
	await expect(
		database.unitAliases.filter((row) => row.alias === 'house gram').toArray()
	).resolves.toMatchObject([
		{ unitId: 'grams', status: 'in_review', submittedByUserId: 'user_alice', householdId: null }
	]);
});

test('a name can stay in the household, and is shared unless someone says so', async () => {
	const { database, screen } = await openSettings();

	await screen.getByTestId('weight-unit').getByRole('button').click();
	await page.getByPlaceholder('Search units').fill('house gram');
	const keep = page.getByRole('checkbox', { name: 'Add this name for this household only' });
	await expect.element(keep).not.toBeChecked();
	await page.getByRole('button', { name: 'What happens otherwise' }).click();
	await expect
		.poll(() => document.querySelector('[data-slot="tooltip-content"]')?.textContent)
		.toContain('Otherwise it goes into review for Maal’s global database');
	await keep.click();
	await page.getByRole('option', { name: 'Add “house gram”' }).click();

	await expect
		.poll(() => database.unitAliases.filter((row) => row.alias === 'house gram').toArray())
		.toMatchObject([{ householdId: 'household_one', submittedByUserId: null }]);
	await expect(database.outbox.toArray()).resolves.toMatchObject([
		{ scopeKind: 'household', scopeId: 'household_one', entityKind: 'unitAlias' }
	]);
});

test('offers and saves units while the foods are still installing', async () => {
	const { database, screen } = await openSettings({ foodsArrive: false });
	// Chosen on another device, so it is here before the food it is about.
	await database.householdFoodDisplayPreferences.put({
		id: uuidv7(),
		householdId: 'household_one',
		foodId: 'flour',
		locale: 'en-US',
		preferredFoodAliasId: 'food_alias_seed_en_us_flour_0',
		preferredMeasureUnitId: 'grams',
		preferredMeasureBaseUnitId: 'grams',
		schemaVersion: 1,
		revision: 1,
		createdAt: '2026-08-21T12:00:00.000Z',
		updatedAt: '2026-08-21T12:00:00.000Z',
		deletedAt: null,
		conflictClocks: {}
	});
	await expect.element(screen.getByRole('button', { name: 'Remove' })).toBeVisible();

	await expect
		.element(screen.getByTestId('weight-unit').getByRole('button'))
		.toHaveTextContent('oz');
	await screen.getByTestId('weight-unit').getByRole('button').click();
	await page.getByText('lb', { exact: true }).click();
	await screen.getByRole('button', { name: 'Save units and names' }).click();

	await expect.poll(async () => database.householdUnitDisplayPreferences.count()).toBe(3);
	await expect(database.foods.count()).resolves.toBe(0);
	await expect(database.householdFoodDisplayPreferences.toArray()).resolves.toMatchObject([
		{ foodId: 'flour', deletedAt: null, revision: 1 }
	]);
});

test('draws one focus ring around the whole search field, inside its own edges', async () => {
	const { screen } = await openSettings();

	await screen.getByTestId('weight-unit').getByRole('button').click();
	const input = page.getByPlaceholder('Search units').element();
	await expect.poll(() => document.activeElement).toBe(input);

	const ringed = [input, ...document.querySelectorAll('[role="group"]')].filter(
		(element) => getComputedStyle(element).outlineStyle === 'solid'
	);
	expect(ringed).toHaveLength(1);
	expect(ringed[0]!.contains(input)).toBe(true);
	expect(ringed[0]!.querySelector('svg')).not.toBeNull();
	const { outlineOffset, outlineWidth } = getComputedStyle(ringed[0]!);
	expect(parseFloat(outlineOffset) + parseFloat(outlineWidth)).toBeLessThanOrEqual(0);
});

test('saves the approved household unit controls directly to Dexie', async () => {
	const { database, screen } = await openSettings();

	await expect.element(screen.getByRole('heading', { name: 'Units and names' })).toBeVisible();
	await screen.getByTestId('weight-unit').getByRole('button').click();
	await page.getByText('lb', { exact: true }).click();
	await expect.element(screen.getByRole('button', { name: 'Save units and names' })).toBeEnabled();

	const poundsAlias = await database.unitAliases
		.filter(
			(alias) => alias.unitId === 'pounds' && alias.alias === 'lb' && alias.locale === 'en-US'
		)
		.first();
	expect(poundsAlias).toBeDefined();
	await database.unitAliases.put({
		...poundsAlias!,
		id: uuidv7(),
		alias: 'pounds (updated)',
		defaultForLocale: false
	});
	await screen.getByTestId('weight-unit').getByRole('button').click();
	await page.getByPlaceholder('Search units').fill('pounds (updated)');
	await expect.element(page.getByRole('option', { name: 'pounds (updated)' })).toBeVisible();
	await userEvent.keyboard('{Escape}');
	await screen.getByRole('button', { name: 'Save units and names' }).click();

	await expect.poll(async () => database.householdUnitDisplayPreferences.count()).toBe(3);
	await expect.poll(async () => database.outbox.count()).toBe(3);
	await expect(
		database.householdUnitDisplayPreferences
			.filter((row) => row.householdId === 'household_one' && row.baseUnitId === 'grams')
			.first()
	).resolves.toMatchObject({ preferredUnitId: 'pounds', deletedAt: null });
	await expect.element(page.getByText('lb', { exact: true })).toBeVisible();
});
