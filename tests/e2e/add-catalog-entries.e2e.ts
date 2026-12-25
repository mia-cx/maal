import { expect, test, type Page } from '@playwright/test';

const databaseName = 'maal-v2:production';

/** Signs Alice in on this device as a member of one household that does not sync. */
const seed = async (name: string) => {
	const at = '2026-08-21T10:00:00.000Z';
	const database = await new Promise<IDBDatabase>((resolve, reject) => {
		const request = indexedDB.open(name);
		request.onsuccess = () => resolve(request.result);
		request.onerror = () => reject(request.error);
	});
	const transaction = database.transaction(
		['profiles', 'households', 'memberships', 'uiState'],
		'readwrite'
	);
	transaction.objectStore('profiles').put({
		profileId: 'profile-alice',
		workosUserId: 'user_alice',
		displayName: 'Alice',
		email: 'alice@example.test',
		locale: 'en-US',
		timezone: 'Europe/Amsterdam',
		pinSalt: null,
		pinVerifier: null,
		lockPolicy: 'none',
		lastUsedAt: at,
		authState: 'authenticated'
	});
	transaction.objectStore('households').put({
		householdId: 'org_family',
		name: 'Family kitchen',
		locale: 'en-US',
		timezone: 'Europe/Amsterdam',
		weekStartsOn: 1,
		defaultPlannedYield: 4,
		preferredDinnerTime: '18:00',
		stalenessThresholdMinutes: 180,
		createdByUserId: 'user_alice',
		deletionState: 'active',
		localOnly: false,
		schemaVersion: 1,
		revision: 1,
		createdAt: at,
		updatedAt: at,
		deletedAt: null,
		conflictClocks: {}
	});
	transaction.objectStore('memberships').put({
		membershipId: 'membership_alice',
		householdId: 'org_family',
		workosUserId: 'user_alice',
		roleSlug: 'member',
		permissions: ['recipes:read', 'recipes:write', 'meals:read', 'meals:write'],
		status: 'active',
		directoryManaged: false,
		workosCreatedAt: at,
		lastVerifiedAt: at,
		updatedAt: at,
		detachedAt: null,
		denialCode: null,
		source: 'workos'
	});
	transaction.objectStore('uiState').put({ key: 'activeProfileId', value: 'profile-alice' });
	transaction
		.objectStore('uiState')
		.put({ key: 'activeHouseholdId:profile-alice', value: 'org_family' });
	await new Promise<void>((resolve, reject) => {
		transaction.oncomplete = () => resolve();
		transaction.onerror = () => reject(transaction.error);
	});
	database.close();
};

/** What the device stored: the added rows and the recipe lines. */
const readSaved = async (name: string) => {
	const database = await new Promise<IDBDatabase>((resolve, reject) => {
		const request = indexedDB.open(name);
		request.onsuccess = () => resolve(request.result);
		request.onerror = () => reject(request.error);
	});
	const all = (store: string) =>
		new Promise<Record<string, unknown>[]>((resolve, reject) => {
			const request = database.transaction(store).objectStore(store).getAll();
			request.onsuccess = () => resolve(request.result);
			request.onerror = () => reject(request.error);
		});
	const added = async (store: string) =>
		(await all(store)).filter(({ status }) => status === 'in_review');
	const saved = {
		foods: await added('foods'),
		units: await added('units'),
		recipes: await all('recipes')
	};
	database.close();
	return saved;
};

/**
 * The outlines of the search input and of the field around it. The production build merges CSS rules
 * and once gave both a ring, which the component tests cannot see.
 */
const focusRings = (page: Page) =>
	page.getByPlaceholder('Search foods').evaluate((input) => {
		const outlineOf = (element: Element) => getComputedStyle(element).outlineStyle;
		return { input: outlineOf(input), field: outlineOf(input.closest('[role="group"]')!) };
	});

/** The open food list. A failure prints both, so it shows whether letters or options are missing. */
const foodList = (page: Page) =>
	page.evaluate(() => ({
		typed: document.querySelector<HTMLInputElement>('input[placeholder^="Search foods"]')?.value,
		options: [...document.querySelectorAll('[role="option"]')].map((option) =>
			option.textContent?.trim()
		)
	}));

/**
 * Waits until a store on the device holds `text`, however slow the machine is. It loops in the page,
 * because `waitForFunction` does not await an async check: the promise itself counts as true.
 */
const whenStored = (page: Page, store: string, text: string) =>
	page.evaluate(
		async ([name, store, text]) => {
			const database = await new Promise<IDBDatabase>((resolve, reject) => {
				const request = indexedDB.open(name);
				request.onsuccess = () => resolve(request.result);
				request.onerror = () => reject(request.error);
			});
			const isStored = async () => {
				const rows = await new Promise<unknown[]>((resolve, reject) => {
					const request = database.transaction(store).objectStore(store).getAll();
					request.onsuccess = () => resolve(request.result);
					request.onerror = () => reject(request.error);
				});
				return JSON.stringify(rows).includes(text);
			};
			while (!(await isStored())) await new Promise((resolve) => setTimeout(resolve, 50));
			database.close();
		},
		[databaseName, store, text] as const
	);

/** Until the shipped foods are on the device, nobody can add one: it may be among them. */
const foodsInstalled = (page: Page) => whenStored(page, 'meta', 'taxonomySeedVersion');

test('adds a missing food and unit while editing a recipe offline', async ({ context, page }) => {
	await page.goto('/menu');
	await expect(page.getByRole('heading', { name: 'Sign in to save your recipes' })).toBeVisible();
	await page.evaluate(seed, databaseName);
	await page.reload();
	await foodsInstalled(page);
	await page.getByRole('button', { name: 'Add recipe' }).click();
	await context.setOffline(true);

	await page.getByLabel('Title').fill('Chili noodles');
	await page.getByLabel('Ingredient 1 amount').fill('2');
	await page.getByRole('button', { name: 'Ingredient 1 unit', exact: true }).click();
	await page.getByPlaceholder('Search units').fill('mug');
	await page.getByRole('option', { name: 'Add “mug”' }).click();
	await page.getByLabel('How much is 1 mug?').fill('1.5');
	await page.getByRole('combobox', { name: 'unit' }).selectOption({ label: 'cup' });
	await page.getByRole('button', { name: 'Save', exact: true }).click();
	await expect(page.getByRole('button', { name: 'Ingredient 1 unit: mug' })).toBeFocused();

	// The keyboard alone: type on the field, keep the food at home, and add it.
	await page.getByRole('button', { name: 'Ingredient 1', exact: true }).focus();
	await page.keyboard.type('chili crisp, to serve');
	await expect
		.poll(() => foodList(page))
		.toEqual({ typed: 'chili crisp, to serve', options: ['Add “chili crisp”'] });
	expect(await focusRings(page)).toEqual({ input: 'none', field: 'solid' });
	await page.keyboard.press('Tab');
	await expect(
		page.getByRole('checkbox', { name: 'Add this food for this household only' })
	).toBeFocused();
	await page.keyboard.press('Space');
	await page.keyboard.press('Shift+Tab');
	await page.keyboard.press('Enter');
	await expect(
		page.getByRole('button', { name: 'Ingredient 1: chili crisp, to serve' })
	).toBeVisible();
	await page.getByRole('button', { name: 'Save recipe' }).click();
	await expect(page.getByRole('button', { name: 'Open Chili noodles' })).toBeVisible();

	const { foods, units, recipes } = await page.evaluate(readSaved, databaseName);
	expect(foods).toMatchObject([{ householdId: 'org_family', submittedByUserId: null }]);
	expect(units).toMatchObject([
		{ householdId: null, submittedByUserId: 'user_alice', baseUnitId: 'milliliters' }
	]);
	expect(units[0]!.toBaseFactor).toBeCloseTo(354.88, 1);
	expect(recipes).toMatchObject([
		{
			ingredients: [
				{
					originalText: '2 mug chili crisp, to serve',
					foodId: foods[0]!.id,
					unitId: units[0]!.id
				}
			]
		}
	]);

	// The next recipe suggests both.
	await page.getByRole('button', { name: 'Add recipe' }).click();
	await page.getByRole('button', { name: 'Ingredient 1', exact: true }).click();
	const search = page.getByPlaceholder('Search foods');
	await search.fill('chili cris');
	await expect(page.getByRole('option')).toHaveText(['chili crisp', 'Add “chili cris”']);

	// Foods that ship go first too, and one of their other names adds nothing.
	await search.fill('flou');
	await expect(page.getByRole('option').first()).toHaveText('all-purpose flour');
	await expect(page.getByRole('option').last()).toHaveText('Add “flou”');
	await search.fill('plain flour');
	await expect(page.getByRole('option').first()).toHaveText('all-purpose flour');
	await expect(page.getByRole('option', { name: /^Add/ })).toHaveCount(0);
});

test('an ingredient typed before the foods arrive is saved, and finds its food later', async ({
	context,
	page
}) => {
	await page.addInitScript(() => {
		const { put } = IDBObjectStore.prototype;
		IDBObjectStore.prototype.put = function (...row) {
			if (this.name === 'foods' && localStorage.getItem('foods-may-arrive') === null) {
				throw new DOMException('This test holds the foods back.', 'AbortError');
			}
			return put.apply(this, row);
		};
	});
	await page.goto('/menu');
	await expect(page.getByRole('heading', { name: 'Sign in to save your recipes' })).toBeVisible();
	await page.evaluate(seed, databaseName);
	await page.reload();
	await page.getByRole('button', { name: 'Add recipe' }).click();
	await context.setOffline(true);

	await page.getByLabel('Title').fill('Pancakes');
	await page.getByLabel('Ingredient 1 amount').fill('2');
	await page.getByRole('button', { name: 'Ingredient 1', exact: true }).focus();
	await page.keyboard.type('flour, sifted');
	await expect(page.getByRole('option')).toHaveCount(0);
	await page.keyboard.press('Enter');
	await expect(page.getByRole('button', { name: 'Ingredient 1: flour, sifted' })).toBeVisible();
	await page.getByRole('button', { name: 'Save recipe' }).click();
	await expect(page.getByRole('button', { name: 'Open Pancakes' })).toBeVisible();
	const { recipes } = await page.evaluate(readSaved, databaseName);
	expect(recipes).toMatchObject([
		{ ingredients: [{ originalText: '2 flour, sifted', foodId: null }] }
	]);

	await context.setOffline(false);
	await page.evaluate(() => localStorage.setItem('foods-may-arrive', 'yes'));
	await page.reload();
	await whenStored(page, 'recipes', '"foodId":"flour"');
});
