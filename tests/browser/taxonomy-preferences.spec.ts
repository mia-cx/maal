import Dexie, { liveQuery } from 'dexie';
import { tick } from 'svelte';
import { uuidv7 } from 'uuidv7';
import { afterEach, expect, test, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';

import { openMaalDatabase, type MaalDatabase } from '$lib/client/local/database.js';
import {
	createHouseholdTaxonomyEditorLiveQuery,
	emptyHouseholdTaxonomyEditorView
} from '$lib/client/taxonomy/index.js';
import HouseholdTaxonomyPreferences from '$lib/components/household/household-taxonomy-preferences.svelte';
import { GLOBAL_FOOD_ALIAS_SEED } from '$lib/domain/taxonomy/global-seed.js';
import '../../src/routes/layout.css';
import { joinHousehold, signIn } from '../fixtures/local-member.js';

const databases: MaalDatabase[] = [];

afterEach(async () => {
	for (const database of databases) database.close();
	await Promise.all(databases.map((database) => Dexie.delete(database.name)));
	databases.length = 0;
});

/** Resolves when weight, volume, and temperature are stored, however slow the machine is. */
const unitsSaved = (database: MaalDatabase) =>
	new Promise<void>((resolve) => {
		const saved = liveQuery(() => database.householdUnitDisplayPreferences.count()).subscribe(
			(count) => {
				if (count < 3) return;
				saved.unsubscribe();
				resolve();
			}
		);
	});

/** A household's own name and unit for flour. */
const flourChoice = () => ({
	id: '01990c69-7f00-7000-8000-0000000000f1',
	householdId: 'household_one',
	foodId: 'flour',
	locale: 'en-US',
	preferredFoodAliasId: 'food_alias_seed_en_us_flour_0',
	preferredMeasureUnitId: 'grams',
	preferredMeasureBaseUnitId: 'grams',
	schemaVersion: 1 as const,
	revision: 1,
	createdAt: '2026-08-21T12:00:00.000Z' as const,
	updatedAt: '2026-08-21T12:00:00.000Z' as const,
	deletedAt: null,
	conflictClocks: {}
});

/** Without `unitsArrive`, only the first batch of unit names is there until `letUnitsArrive` runs. */
const openSettings = async ({ foodsArrive = true, unitsArrive = true } = {}) => {
	const database = await openMaalDatabase(`taxonomy-browser-${crypto.randomUUID()}`, {
		waitForCatalog: foodsArrive
	});
	databases.push(database);
	if (!foodsArrive) {
		vi.spyOn(database.foods, 'bulkPut').mockReturnValue(
			Dexie.Promise.resolve(new Promise(() => {}))
		);
	}
	const { promise, resolve: letUnitsArrive } = Promise.withResolvers<void>();
	if (!unitsArrive) {
		const install = database.unitAliases.bulkPut.bind(database.unitAliases);
		vi.spyOn(database.unitAliases, 'bulkPut')
			.mockImplementation(((rows: never) =>
				Dexie.Promise.resolve(promise).then(() => install(rows))) as never)
			.mockImplementationOnce(((rows: never) => install(rows)) as never);
	}
	// After the holds above, or the catalog installs in the meantime.
	await signIn(database);
	await joinHousehold(database, 'household_one');
	const props = {
		database,
		authSlotId: 'slot-alice',
		originDeviceId: uuidv7(),
		workosUserId: 'user_alice',
		householdId: 'household_one',
		locale: 'en-US',
		canManageHousehold: true
	};
	const screen = await render(HouseholdTaxonomyPreferences, props);
	return { database, props, screen, letUnitsArrive };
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
	await unitsSaved(database);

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
	await database.householdFoodDisplayPreferences.put(flourChoice());
	await expect.element(screen.getByRole('button', { name: 'Remove' })).toBeVisible();

	await expect
		.element(screen.getByTestId('weight-unit').getByRole('button'))
		.toHaveTextContent('oz');
	await screen.getByTestId('weight-unit').getByRole('button').click();
	await page.getByText('lb', { exact: true }).click();
	await screen.getByRole('button', { name: 'Save units and names' }).click();

	await unitsSaved(database);
	await expect(database.foods.count()).resolves.toBe(0);
	await expect(database.householdFoodDisplayPreferences.toArray()).resolves.toMatchObject([
		{ foodId: 'flour', deletedAt: null, revision: 1 }
	]);
});

test('shows no unit until all units are installed, so none stays empty', async () => {
	const { database, props, screen, letUnitsArrive } = await openSettings({
		foodsArrive: false,
		unitsArrive: false
	});
	const unitButtons = screen.getByRole('group', { name: 'Units' }).getByRole('button');
	const weight = screen.getByTestId('weight-unit').getByRole('button');
	// Ounces are in the first batch and Fahrenheit is not, so a form that did not wait has one of them.
	let halfInstalled = emptyHouseholdTaxonomyEditorView();
	const stop = createHouseholdTaxonomyEditorLiveQuery(database, props).subscribe(
		(view) => (halfInstalled = view)
	);
	await expect.poll(() => halfInstalled.unitOptions.weightPresetOptions[0]?.value).toBe('oz');
	stop();
	expect(halfInstalled.unitOptions.temperaturePresetOptions).toEqual([]);
	await tick();
	await expect.element(weight).not.toHaveTextContent('oz');
	// An edit made now would replace overrides that are not on screen yet.
	const addOverride = screen.getByRole('button', { name: /^Name a / });
	await expect.element(weight).toBeDisabled();
	await expect.element(addOverride.nth(0)).toBeDisabled();
	await expect.element(addOverride.nth(1)).toBeDisabled();

	letUnitsArrive();

	await expect.element(weight).toBeEnabled();
	await expect.element(addOverride.nth(1)).toBeEnabled();
	await expect.element(weight).toHaveTextContent('oz');
	await expect.element(unitButtons.nth(1)).toHaveTextContent('cup');
	await expect.element(unitButtons.nth(2)).toHaveTextContent('°F');
});

test('a food name that arrives leaves the unit someone just picked', async () => {
	const { database, screen } = await openSettings({ foodsArrive: false });
	await database.householdFoodDisplayPreferences.put(flourChoice());
	const weight = screen.getByTestId('weight-unit').getByRole('button');
	await expect.element(weight).toHaveTextContent('oz');
	await weight.click();
	await page.getByText('lb', { exact: true }).click();

	await database.foodAliases.put(
		GLOBAL_FOOD_ALIAS_SEED.find(({ id }) => id === flourChoice().preferredFoodAliasId)!
	);

	await expect.element(screen.getByText('all-purpose flour')).toBeVisible();
	await expect.element(weight).toHaveTextContent('lb');
});

test('a new household language drops what was picked for the old one', async () => {
	const { props, screen } = await openSettings();
	const weight = screen.getByTestId('weight-unit').getByRole('button');
	await expect.element(weight).toHaveTextContent('oz');
	await weight.click();
	await page.getByText('lb', { exact: true }).click();
	await expect.element(weight).toHaveTextContent('lb');

	await screen.rerender({ ...props, locale: 'nl-NL' });

	await expect.element(weight).toHaveTextContent(/^g\b/);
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

test('says that units were not saved, until a save works', async () => {
	const { database, screen } = await openSettings();
	await screen.getByTestId('weight-unit').getByRole('button').click();
	await page.getByText('lb', { exact: true }).click();
	const refuse = () => {
		throw new Error('The storage is full.');
	};
	database.householdUnitDisplayPreferences.hook('creating', refuse);
	await screen.getByRole('button', { name: 'Save units and names' }).click();
	await expect.element(page.getByRole('alert')).toBeVisible();

	database.householdUnitDisplayPreferences.hook('creating').unsubscribe(refuse);
	await screen.getByRole('button', { name: 'Save units and names' }).click();
	await expect.element(page.getByRole('alert')).not.toBeInTheDocument();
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

	await unitsSaved(database);
	await expect.poll(async () => database.outbox.count()).toBe(3);
	await expect(
		database.householdUnitDisplayPreferences
			.filter((row) => row.householdId === 'household_one' && row.baseUnitId === 'grams')
			.first()
	).resolves.toMatchObject({ preferredUnitId: 'pounds', deletedAt: null });
	await expect.element(page.getByText('lb', { exact: true })).toBeVisible();
});
