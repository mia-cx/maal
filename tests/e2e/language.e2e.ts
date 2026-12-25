import { expect, test, type Page } from '@playwright/test';

import { holdSlotReads } from './slot-reads';

const language = (page: Page) => page.locator('html');
/** The planner without a profile. Its one text is already in every language. */
const signIn = (page: Page, name: string) => page.getByRole('link', { name, exact: true });

/** Signs in someone whose browser was French at the time. */
const seedFrenchProfile = async () => {
	const database = await new Promise<IDBDatabase>((resolve, reject) => {
		const request = indexedDB.open('maal-v2:production');
		request.onerror = () => reject(request.error);
		request.onsuccess = () => resolve(request.result);
	});
	const profileId = '01990c69-7f00-7000-8000-000000000001';
	const transaction = database.transaction(['profiles', 'uiState'], 'readwrite');
	transaction.objectStore('profiles').put({
		profileId,
		workosUserId: 'user_alice',
		displayName: 'Alice de Vries',
		email: 'alice@example.test',
		profilePictureUrl: null,
		locale: 'fr-FR',
		timezone: 'Europe/Paris',
		pinSalt: null,
		pinVerifier: null,
		lockPolicy: 'none',
		lastUsedAt: '2026-08-21T12:00:00.000Z',
		authState: 'authenticated'
	});
	transaction.objectStore('uiState').put({ key: 'activeProfileId', value: profileId });
	await new Promise<void>((resolve, reject) => {
		transaction.oncomplete = () => resolve();
		transaction.onerror = () => reject(transaction.error);
	});
	database.close();
};

test('a translated address opens the planner in that language, also offline', async ({
	context,
	page
}) => {
	await page.goto('/nl/plan');
	await expect(page).toHaveURL(/\/plan$/);
	await expect(language(page)).toHaveAttribute('lang', 'nl');
	await expect(signIn(page, 'Inloggen')).toBeVisible();

	await page.evaluate(async () => navigator.serviceWorker.ready.then(() => undefined));
	await expect
		.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller)))
		.toBe(true);
	await context.setOffline(true);
	await page.reload();
	await expect(signIn(page, 'Inloggen')).toBeVisible();

	await page.goto('/de/plan');
	await expect(page).toHaveURL(/\/plan$/);
	await expect(signIn(page, 'Anmelden')).toBeVisible();
});

test('a choice holds until the page closes when the browser stores nothing', async ({ page }) => {
	await page.addInitScript(() => {
		Storage.prototype.setItem = () => {
			throw new DOMException('Blocked', 'QuotaExceededError');
		};
	});
	await page.goto('/nl/plan');
	await expect(signIn(page, 'Inloggen')).toBeVisible();
});

test.describe('on a Dutch device', () => {
	test.use({ locale: 'nl-NL' });

	test('the planner is in Dutch, until someone picks a language on the homepage', async ({
		page
	}) => {
		await page.goto('/plan');
		await expect(signIn(page, 'Inloggen')).toBeVisible();

		await page.goto('/');
		await expect(language(page)).toHaveAttribute('lang', 'en');
		await page.getByRole('link', { name: 'Deutsch' }).click();
		await expect(page).toHaveURL(/\/de\/$/);
		await page.goto('/plan');
		await expect(signIn(page, 'Anmelden')).toBeVisible();

		await page.goto('/de/');
		await page.getByRole('link', { name: 'English' }).click();
		await expect(page).toHaveURL(new URL('/', page.url()).href);
		await page.goto('/plan');
		await expect(signIn(page, 'Sign in')).toBeVisible();
	});
});

test('the planner follows the profile, until someone picks a language in the settings', async ({
	page
}) => {
	await holdSlotReads(page);
	await page.goto('/plan');
	await expect(signIn(page, 'Sign in')).toBeVisible();
	await page.evaluate(seedFrenchProfile);
	await page.goto('/plan?settings=account');
	await expect(language(page)).toHaveAttribute('lang', 'fr');

	await page.getByRole('combobox', { name: 'Langue' }).selectOption('Deutsch');
	await expect(page.getByRole('combobox', { name: 'Sprache' })).toHaveValue('de');
	await expect(language(page)).toHaveAttribute('lang', 'de');

	await page.reload();
	await expect(page.getByRole('combobox', { name: 'Sprache' })).toHaveValue('de');
});

test.describe('on a dark device', () => {
	test.use({ colorScheme: 'dark' });

	test('the planner is dark before its scripts are there', async ({ page }) => {
		await page.route('**/_app/**', (route) => route.abort());
		await page.goto('/plan');
		await expect(language(page)).toHaveCSS('background-color', 'rgb(10, 10, 10)');
	});
});
