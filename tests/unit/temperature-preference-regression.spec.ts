import 'fake-indexeddb/auto';

import Dexie from 'dexie';
import { get } from 'svelte/store';
import { uuidv7 } from 'uuidv7';
import { afterEach, expect, test } from 'vitest';

import {
	getMaalDatabaseName,
	openMaalDatabase,
	type MaalDatabase
} from '$lib/client/local/database.js';
import { getUnitAliases, readUnitAliases } from '$lib/client/taxonomy/alias-names.js';
import {
	createHouseholdTaxonomyEditorLiveQuery,
	createTaxonomyPreferencesLiveQuery,
	loadDisplayOverrideRows,
	loadEffectiveTaxonomyPreferences,
	saveHouseholdDisplayOverrides
} from '$lib/client/taxonomy/index.js';
import { convertInstructionTemperatures } from '$lib/recipes/instruction-temperatures.js';

import { joinHousehold, signIn } from '../fixtures/local-member.js';

const environment = `temperature-preference-${crypto.randomUUID()}`;
const databases: MaalDatabase[] = [];

afterEach(async () => {
	for (const database of databases) database.close();
	await Dexie.delete(getMaalDatabaseName(environment));
});

test('keeps Fahrenheit through fallback-locale live updates and a fresh database reload', async () => {
	const params = {
		workosUserId: 'user_alice',
		householdId: 'household_one',
		// A language the catalog has no names in, so every name falls back to English.
		locale: 'fi-FI'
	};
	const database = await openMaalDatabase(environment);
	databases.push(database);
	await signIn(database);
	await joinHousehold(database, params.householdId);

	expect((await readUnitAliases(database)).filter(({ locale }) => locale.startsWith('fi'))).toEqual(
		[]
	);

	const editor = createHouseholdTaxonomyEditorLiveQuery(database, params);
	const preferences = createTaxonomyPreferencesLiveQuery(database, params);
	const editorUpdates: string[] = [];
	const preferenceUpdates: string[] = [];
	const unsubscribeEditor = editor.subscribe((view) => {
		editorUpdates.push(view.displayOverrideRows.preferredTemperatureUnit ?? 'unset');
	});
	const unsubscribePreferences = preferences.subscribe((value) => {
		preferenceUpdates.push(value.unitChoices.celsius?.unitIds[0] ?? 'unset');
	});

	await saveHouseholdDisplayOverrides(
		{
			database,
			authSlotId: 'slot-alice',
			originDeviceId: uuidv7(),
			occurredAt: '2026-08-22T08:00:00.000Z'
		},
		params,
		{
			preferredMassUnit: 'g',
			preferredVolumeUnit: 'ml',
			preferredTemperatureUnit: '°F',
			unitOverrides: [],
			ingredientOverrides: []
		}
	);

	await expect.poll(() => editorUpdates.at(-1)).toBe('°F');
	await expect.poll(() => preferenceUpdates.at(-1)).toBe('fahrenheit');
	expect(convertInstructionTemperatures('Bake at 200°C.', get(preferences))).toBe('Bake at 390°F.');

	const stored = await database.householdUnitDisplayPreferences
		.filter((row) => row.baseUnitId === 'celsius')
		.first();
	expect(stored).toMatchObject({
		householdId: params.householdId,
		locale: 'fi-FI',
		preferredUnitId: 'fahrenheit',
		deletedAt: null
	});
	await expect(getUnitAliases(database, [stored!.preferredUnitAliasId!])).resolves.toMatchObject([
		{
			unitId: 'fahrenheit',
			baseUnitId: 'celsius',
			alias: '°F',
			locale: 'en-US'
		}
	]);

	unsubscribeEditor();
	unsubscribePreferences();
	database.close();

	const reopened = await openMaalDatabase(environment);
	databases.push(reopened);
	await expect(
		loadDisplayOverrideRows(reopened, params.householdId, params.locale)
	).resolves.toMatchObject({
		preferredTemperatureUnit: '°F'
	});
	expect(
		convertInstructionTemperatures(
			'Bake at 200°C.',
			await loadEffectiveTaxonomyPreferences(reopened, params)
		)
	).toBe('Bake at 390°F.');
});
