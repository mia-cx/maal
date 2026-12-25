import Dexie from 'dexie';
import { uuidv7 } from 'uuidv7';
import { afterEach, expect, test } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';

import { clearBrowserDatabasePromises, getBrowserDatabase } from '$lib/client/local/browser.js';
import { activeHouseholdKey } from '$lib/client/local/profiles.js';
import HouseholdPage from '../../src/routes/(app)/household/+page.svelte';

const timestamp = '2026-08-22T09:00:00.000Z' as const;
const profileId = uuidv7();

afterEach(async () => {
	const database = await getBrowserDatabase();
	database.close();
	await Dexie.delete(database.name);
	clearBrowserDatabasePromises();
});

test('the copy of a household still says which meals are missing once it opens', async () => {
	const database = await getBrowserDatabase();
	await database.profiles.put({
		profileId,
		workosUserId: 'user_alice',
		displayName: 'Alice',
		email: 'alice@example.test',
		profilePictureUrl: null,
		locale: 'en-NL',
		timezone: 'Europe/Amsterdam',
		pinSalt: null,
		pinVerifier: null,
		lockPolicy: 'none',
		lastUsedAt: timestamp,
		authState: 'authenticated'
	});
	await database.households.put({
		householdId: 'org_family',
		name: 'Family',
		locale: 'en-NL',
		timezone: 'Europe/Amsterdam',
		weekStartsOn: 1,
		defaultPlannedYield: 2,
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
	await database.memberships.put({
		membershipId: 'membership-family',
		householdId: 'org_family',
		workosUserId: 'user_alice',
		roleSlug: 'admin',
		permissions: ['households:write', 'recipes:read', 'recipes:write', 'meals:read', 'meals:write'],
		status: 'detached',
		directoryManaged: false,
		workosCreatedAt: timestamp,
		lastVerifiedAt: timestamp,
		updatedAt: timestamp,
		detachedAt: timestamp,
		denialCode: 'membership_revoked',
		source: 'workos'
	});
	await database.uiState.bulkPut([
		{ key: 'activeProfileId', value: profileId },
		{ key: activeHouseholdKey(profileId), value: 'org_family' }
	]);
	await database.table('meals').put({
		id: uuidv7(),
		householdId: 'org_family',
		title: 'Unreadable soup',
		followsRecipe: true,
		deletedAt: null
	});

	render(HouseholdPage);
	await page.getByRole('button', { name: 'Make editable copy' }).click();
	await page.getByRole('dialog').getByRole('button', { name: 'Make local copy' }).click();

	await expect
		.poll(async () => (await database.uiState.get(activeHouseholdKey(profileId)))?.value)
		.not.toBe('org_family');
	await expect.element(page.getByText('Detached household snapshot')).not.toBeInTheDocument();
	await expect
		.element(page.getByText('1 meal is left out of the copy because of damage.'))
		.toBeVisible();
});
