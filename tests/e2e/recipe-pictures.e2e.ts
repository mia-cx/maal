import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { readFile } from 'node:fs/promises';

import { expect, test, type Page } from '@playwright/test';

const seedProfile = async (page: Page): Promise<void> => {
	await page.goto('/menu');
	await expect(page.getByRole('heading', { name: 'My Menu' })).toBeVisible();
	await page.evaluate(async () => {
		const name = (await indexedDB.databases()).find(({ name }) =>
			name?.startsWith('maal-v2:')
		)?.name;
		if (!name) throw new Error('Maal database was not initialized.');
		const database = await new Promise<IDBDatabase>((resolve, reject) => {
			const request = indexedDB.open(name);
			request.onsuccess = () => resolve(request.result);
			request.onerror = () => reject(request.error);
		});
		await new Promise<void>((resolve, reject) => {
			const transaction = database.transaction(['profiles', 'uiState'], 'readwrite');
			transaction.objectStore('profiles').put({
				profileId: 'profile-alice',
				workosUserId: 'user_alice',
				displayName: 'Alice',
				email: 'alice@example.test',
				profilePictureUrl: null,
				locale: 'en-US',
				timezone: 'Europe/Amsterdam',
				pinSalt: null,
				pinVerifier: null,
				lockPolicy: 'none',
				lastUsedAt: '2026-08-21T10:00:00.000Z',
				authState: 'reauthRequired'
			});
			transaction.objectStore('uiState').put({ key: 'activeProfileId', value: 'profile-alice' });
			transaction.oncomplete = () => resolve();
			transaction.onerror = () => reject(transaction.error);
		});
		database.close();
	});
	await page.evaluate(async () => navigator.serviceWorker.ready.then(() => undefined));
	await page.reload();
	await expect
		.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller)))
		.toBe(true);
};

const cardPicture = (page: Page, title: string) =>
	page.getByRole('button', { name: `Open ${title}` }).locator('img');

const linkPicture = async (page: Page, address: string): Promise<void> => {
	await page.getByRole('button', { name: 'Change picture' }).click();
	await page.getByLabel('Picture link').fill(address);
};

/** The picture has pixels: it loaded and is not a broken image. */
const expectShown = (page: Page, title: string) =>
	expect
		.poll(() => cardPicture(page, title).evaluate((image: HTMLImageElement) => image.naturalWidth))
		.toBeGreaterThan(0);

test('an uploaded photo still shows after an offline reload, without the plan', async ({
	context,
	page
}) => {
	const serverRequests: string[] = [];
	page.on('request', (request) => {
		if (new URL(request.url()).pathname.startsWith('/api/')) serverRequests.push(request.url());
	});
	await seedProfile(page);

	await context.setOffline(true);
	await page.getByRole('button', { name: 'Add recipe' }).click();
	await page.getByLabel('Title').fill('Soup with a photo');
	await page.locator('input[type=file][accept="image/*"]').setInputFiles('static/icon-512.png');
	await page.getByRole('button', { name: 'Save recipe' }).click();
	await expectShown(page, 'Soup with a photo');

	await page.reload({ waitUntil: 'domcontentloaded' });
	await expectShown(page, 'Soup with a photo');
	expect(serverRequests).toEqual([]);
});

test.describe('a photo on another website', () => {
	let website: Server;
	let origin: string;

	test.beforeAll(async () => {
		const photo = await readFile('static/icon-192.png');
		website = createServer((request, response) => {
			response.setHeader('content-type', 'image/png');
			response.setHeader('cache-control', 'no-store');
			if (request.url?.startsWith('/open')) {
				response.setHeader('access-control-allow-origin', '*');
			}
			response.end(photo);
		});
		await new Promise<void>((resolve) => website.listen(0, '127.0.0.1', resolve));
		origin = `http://127.0.0.1:${(website.address() as AddressInfo).port}`;
	});
	test.afterAll(() => new Promise((resolve) => website.close(resolve)));

	for (const [kind, path] of [
		['allows other sites to read it', '/open.png'],
		['does not', '/closed.png']
	]) {
		test(`stays visible offline when the website ${kind}`, async ({ context, page }) => {
			await seedProfile(page);
			await page.getByRole('button', { name: 'Add recipe' }).click();
			await page.getByLabel('Title').fill('Linked soup');
			await linkPicture(page, `${origin}${path}`);
			await page.getByRole('button', { name: 'Save recipe' }).click();
			await expectShown(page, 'Linked soup');
			await expect
				.poll(() =>
					page.evaluate(async () => (await (await caches.open('maal-photos')).keys()).length)
				)
				.toBe(1);

			await context.setOffline(true);
			await page.reload({ waitUntil: 'domcontentloaded' });
			await expectShown(page, 'Linked soup');
		});
	}

	test('gives way to the card without a picture when it is gone', async ({ page }) => {
		await seedProfile(page);
		await page.getByRole('button', { name: 'Add recipe' }).click();
		await page.getByLabel('Title').fill('Soup without a photo');
		await linkPicture(page, 'http://127.0.0.1:9/gone.png');
		await page.getByRole('button', { name: 'Save recipe' }).click();
		await expect(page.getByRole('button', { name: 'Open Soup without a photo' })).toBeVisible();
		await expect(cardPicture(page, 'Soup without a photo')).toHaveCount(0);
	});
});
