import 'fake-indexeddb/auto';

import Dexie from 'dexie';
import { afterEach, expect, test, vi } from 'vitest';

import {
	activeHouseholdKey,
	addOrUpdateLocalProfile,
	openMaalDatabase,
	readActiveProfile,
	switchActiveProfile,
	type MaalDatabase
} from '$lib/client/local/index.js';
import { readHouseholdMeals } from '$lib/client/meals/index.js';
import { createRecipeFromEditor, readRecipeLibrary } from '$lib/client/recipes/index.js';
import { linkRecipeFoods } from '$lib/client/recipes/food-links.js';
import { openTestProfile, removeTestProfiles } from '$lib/client/test-profile.js';
import { overwriteGetLocale } from '$lib/paraglide/runtime';

// The dishes are named in the page's language, which a browser reads from the address.
overwriteGetLocale(() => 'en');

let database: MaalDatabase;

afterEach(async () => {
	vi.useRealTimers();
	database.close();
	await Dexie.delete(database.name);
});

const everyRow = async (): Promise<Record<string, unknown[]>> => {
	// Links that arrive after a save would change rows between two readings.
	await linkRecipeFoods(database);
	return Object.fromEntries(
		await Promise.all(
			database.tables.map(async (table) => [table.name, await table.toArray()] as const)
		)
	);
};

test('a test profile opens a filled household, planned around today', async () => {
	database = await openMaalDatabase(`test-profile-${crypto.randomUUID()}`);
	// A Monday: only last week's meals have passed.
	vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 7, 24, 12) });
	await openTestProfile(database);

	const profile = await readActiveProfile(database);
	expect(profile?.displayName).toBe('Alice de Vries');
	const library = await readRecipeLibrary(database, profile!.workosUserId);
	expect(library.active).toHaveLength(14);
	expect(library.recoverable).toHaveLength(2);
	expect(library.unreadableIds).toEqual([]);

	const open = await database.uiState.get(activeHouseholdKey(profile!.profileId));
	const { meals } = await readHouseholdMeals(database, open!.value as string);
	const dates = meals.map(({ date }) => date);
	expect(dates).toContain('2026-08-24');
	expect(dates).toContain('2026-08-31');
	expect(dates).toContain(null);
	expect(meals.filter(({ status }) => status !== 'planned').map(({ date }) => date)).toEqual([
		'2026-08-18',
		'2026-08-20',
		'2026-08-21'
	]);
});

test('using a test profile that is already here keeps what was changed in it', async () => {
	database = await openMaalDatabase(`test-profile-${crypto.randomUUID()}`);
	await openTestProfile(database);
	const { householdId } = (await database.households.toArray()).find(
		({ name }) => name === 'Canal kitchen'
	)!;
	await database.households.update(householdId, { name: 'Our boat' });
	const noor = await database.profiles
		.filter(({ displayName }) => /Noor/.test(displayName))
		.first();
	await switchActiveProfile(database, noor!.profileId);

	await openTestProfile(database);

	expect((await database.households.get(householdId))?.name).toBe('Our boat');
	expect((await readActiveProfile(database))?.displayName).toBe('Alice de Vries');
});

test('removing the test profiles leaves everything else on the device as it was', async () => {
	database = await openMaalDatabase(`test-profile-${crypto.randomUUID()}`);
	const real = '01990c69-7f00-7000-8000-000000000001';
	await addOrUpdateLocalProfile(database, {
		profileId: real,
		workosUserId: 'user_real',
		displayName: 'Someone real',
		email: null,
		profilePictureUrl: null,
		locale: 'en-NL',
		timezone: null,
		pinSalt: null,
		pinVerifier: null,
		lockPolicy: 'none',
		lastUsedAt: '2026-08-21T12:00:00.000Z',
		authState: 'authenticated'
	});
	await switchActiveProfile(database, real);
	await createRecipeFromEditor(
		database,
		{
			authSlotId: `signed-out:${real}`,
			ownerUserId: 'user_real',
			originDeviceId: (await database.meta.get('deviceId'))!.value as string
		},
		{
			title: 'My own soup',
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
			ingredients: [{ id: null, amount: '1', unit: '', item: 'onion' }],
			instructions: []
		}
	);
	const before = await everyRow();

	await openTestProfile(database);
	expect(await database.profiles.count()).toBe(4);
	await removeTestProfiles(database);

	expect(await everyRow()).toEqual(before);
});
