import { uuidv7 } from 'uuidv7';
import { beforeEach, expect, test } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';

import { getBrowserDatabase } from '$lib/client/local/browser.js';
import type { MaalDatabase } from '$lib/client/local/database.js';
import { deleteLocalHousehold } from '$lib/client/local/households.js';
import { activeHouseholdKey, removeProfileFromDevice } from '$lib/client/local/profiles.js';
import { planRecipeAsMeal, saveMealCheckIn } from '$lib/client/meals/index.js';
import { createRecipeFromEditor } from '$lib/client/recipes/index.js';
import MenuPage from '../../src/routes/(app)/menu/+page.svelte';
import '../../src/routes/layout.css';

const profileId = uuidv7();
const householdId = 'org_kitchen';
const at = '2026-08-01T10:00:00.000Z';
const context = {
	authSlotId: `signed-out:${profileId}`,
	ownerUserId: 'user_alice',
	reporterUserId: 'user_alice',
	householdId,
	originDeviceId: uuidv7()
};
let database: MaalDatabase;
let recipeIds: Record<string, string>;

beforeEach(async () => {
	database = await getBrowserDatabase();
	for (const table of [database.uiState, database.meals, database.mealCheckIns, database.recipes]) {
		await table.clear();
	}
	await database.profiles.put({
		profileId,
		workosUserId: 'user_alice',
		displayName: 'Alice',
		email: 'alice@example.test',
		profilePictureUrl: null,
		locale: 'en-NL',
		timezone: null,
		pinSalt: null,
		pinVerifier: null,
		lockPolicy: 'none',
		lastUsedAt: at,
		authState: 'reauthRequired'
	});
	await database.households.put({
		householdId,
		name: 'Kitchen',
		locale: 'en-NL',
		timezone: null,
		weekStartsOn: 1,
		defaultPlannedYield: 2,
		preferredDinnerTime: null,
		stalenessThresholdMinutes: 180,
		createdByUserId: 'user_alice',
		deletionState: 'active',
		localOnly: true,
		schemaVersion: 1,
		revision: 0,
		createdAt: at,
		updatedAt: at,
		deletedAt: null,
		conflictClocks: {}
	});
	await database.memberships.put({
		membershipId: uuidv7(),
		householdId,
		workosUserId: 'user_alice',
		roleSlug: 'admin',
		permissions: ['households:write', 'recipes:read', 'recipes:write', 'meals:read', 'meals:write'],
		status: 'active',
		directoryManaged: false,
		workosCreatedAt: at,
		lastVerifiedAt: at,
		updatedAt: at,
		detachedAt: null,
		denialCode: null,
		source: 'localFork'
	});
	await database.uiState.bulkPut([
		{ key: 'activeProfileId', value: profileId },
		{ key: activeHouseholdKey(profileId), value: householdId }
	]);
	recipeIds = {};
	for (const title of ['Apple pie', 'Stew']) {
		const recipe = await createRecipeFromEditor(database, context, {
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
			yield: null,
			ingredients: [],
			instructions: []
		});
		recipeIds[title] = recipe.id;
	}
});

const cook = async (title: string) => {
	const meal = await planRecipeAsMeal(database, context, recipeIds[title]!, { date: '2026-08-10' });
	await saveMealCheckIn(database, context, meal.id, { status: 'cooked', verdict: 'neutral' });
};

/** The titles in every order the menu ever drew them in. */
const watchOrders = (): string[] => {
	const orders: string[] = [];
	const read = () => {
		const titles = [...document.querySelectorAll('.recipe')].map((card) =>
			['Apple pie', 'Stew'].find((title) => card.textContent.includes(title))!
		);
		if (titles.length === 2 && orders.at(-1) !== titles.join()) orders.push(titles.join());
	};
	new MutationObserver(read).observe(document.body, { childList: true, subtree: true });
	return orders;
};

test('recipes keep their place while the menu is open, and get their new one on the next visit', async () => {
	await cook('Stew');
	const orders = watchOrders();
	const first = await render(MenuPage);
	await expect.element(page.getByText('Cooked 1×')).toBeVisible();

	for (let time = 0; time < 3; time += 1) await cook('Apple pie');
	await expect.element(page.getByText('Cooked 3×')).toBeVisible();
	expect(orders).toEqual(['Stew,Apple pie']);
	await first.unmount();

	const second = await render(MenuPage);
	await expect.element(page.getByText('Cooked 3×')).toBeVisible();
	expect(orders).toEqual(['Stew,Apple pie', 'Apple pie,Stew']);
	await second.unmount();
});

test.each([
	['household', () => deleteLocalHousehold(database, { profileId, householdId })],
	['profile', () => removeProfileFromDevice(database, profileId)]
])('what the menu remembers goes with the %s', async (_what, remove) => {
	await cook('Stew');
	const remembered = async () =>
		(await database.uiState.toArray()).filter(({ value }) =>
			JSON.stringify(value).includes(recipeIds['Stew']!)
		).length;
	const screen = await render(MenuPage);
	await expect.poll(remembered).toBe(1);
	await screen.unmount();

	await remove();

	expect(await remembered()).toBe(0);
});
