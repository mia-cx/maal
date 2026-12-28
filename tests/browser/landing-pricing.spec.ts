import { expect, test } from 'vitest';
import { render } from 'vitest-browser-svelte';

import { getBrowserDatabase } from '$lib/client/local/browser.js';
import {
	browserDatabaseEnvironment,
	getMaalDatabaseName
} from '$lib/client/local/database-name.js';

import LandingPage from '../../src/routes/(public)/+page.svelte';

test('shows a signed-out visitor the same prices as search engines, with a way to subscribe', async () => {
	const price = { currency: 'eur', intervalCount: 1 };
	const screen = await render(LandingPage, {
		data: {
			prices: [
				{
					...price,
					id: 'price_m',
					lookupKey: 'maal_monthly_v1',
					amountMinor: 450,
					interval: 'month'
				},
				{
					...price,
					id: 'price_y',
					lookupKey: 'maal_yearly_v1',
					amountMinor: 4500,
					interval: 'year'
				}
			]
		}
	});

	await expect.element(screen.getByText('€4.50 per month')).toBeVisible();
	await expect.element(screen.getByText('€45 per year')).toBeVisible();
	await expect
		.element(screen.getByRole('link', { name: 'Start subscription' }))
		.toHaveAttribute('href', '/auth/login?returnTo=%2Fhousehold%23plan');

	const jsonLd = document.head.querySelector('script[type="application/ld+json"]')!.textContent!;
	const app = JSON.parse(jsonLd)['@graph'].find(
		(node: { '@type': string }) => node['@type'] === 'SoftwareApplication'
	);
	expect(app.offers).toMatchObject([
		{ price: 0 },
		{ price: 4.5, priceCurrency: 'EUR' },
		{ price: 45, priceCurrency: 'EUR' }
	]);
	// Only the app makes a database.
	const names = (await indexedDB.databases()).map(({ name }) => name);
	expect(names).not.toContain(getMaalDatabaseName(browserDatabaseEnvironment()));
});

test('someone who is signed in on this device subscribes without signing in again', async () => {
	const database = await getBrowserDatabase();
	try {
		await database.profiles.put({
			profileId: 'profile_alice',
			workosUserId: 'user_alice',
			authState: 'authenticated'
		} as never);
		await database.uiState.put({ key: 'activeProfileId', value: 'profile_alice' });
		const screen = await render(LandingPage, { data: { prices: [] } });
		await expect
			.element(screen.getByRole('link', { name: 'Start subscription' }))
			.toHaveAttribute('href', '/household#plan');
	} finally {
		await database.delete();
	}
});
