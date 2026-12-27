import { afterEach, expect, test, vi } from 'vitest';

import { getBrowserDatabase } from '$lib/client/local/browser.js';
import { catalogReady } from '$lib/client/local/database.js';
import { startPlanner } from '$lib/client/start.js';

// The first screen never comes, so whatever waits for it never starts, also not after the test.
vi.mock('$lib/first-screen.js', () => ({ afterFirstScreen: () => new Promise(() => {}) }));

const address = window.location.href;

afterEach(async () => {
	window.history.replaceState(null, '', address);
	vi.unstubAllGlobals();
	const database = await getBrowserDatabase();
	await catalogReady(database);
	await database.delete();
});

test('someone back from Stripe gets the plan of the household they paid for, before the page is done', async () => {
	const database = await getBrowserDatabase();
	const profileId = '01990c69-7f00-7000-8000-000000000031';
	await database.authSlots.put({
		authSlotId: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
		profileId,
		workosUserId: 'user_alice',
		sessionState: 'authenticated'
	} as never);
	const openHousehold = (householdId: string) =>
		database.uiState.put({ key: `activeHouseholdId:${profileId}`, value: householdId });
	await database.uiState.put({ key: 'activeProfileId', value: profileId });
	await openHousehold('org_paid');
	const asked: string[] = [];
	// Without an answer, nothing uses the database again after the test deletes it.
	vi.stubGlobal('fetch', (input: RequestInfo | URL) => {
		asked.push(String(input));
		return new Promise(() => {});
	});
	const url = new URL(address);
	url.searchParams.set('billing', 'returned');
	window.history.replaceState(null, '', url);

	await startPlanner({ personal: false });
	await expect.poll(() => asked).not.toEqual([]);
	await openHousehold('org_other');

	expect(asked).toEqual([expect.stringContaining('householdId=org_paid')]);
});
