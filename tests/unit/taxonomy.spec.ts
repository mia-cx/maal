import 'fake-indexeddb/auto';

import Dexie from 'dexie';
import { Schema } from 'effect';
import { get } from 'svelte/store';
import { uuidv7 } from 'uuidv7';
import { afterEach, describe, expect, test, vi } from 'vitest';

import {
	catalogReady,
	getMaalDatabaseName,
	openMaalDatabase,
	type MaalDatabase
} from '$lib/client/local/database.js';
import {
	addName,
	addUnit,
	createTaxonomyPreferencesLiveQuery,
	createHouseholdTaxonomyEditorLiveQuery,
	decodeTaxonomyRecord,
	deleteTaxonomyRecord,
	encodeTaxonomyRecord,
	loadDisplayOverrideRows,
	loadEffectiveTaxonomyPreferences,
	loadFoodOptions,
	loadUnitOptions,
	saveHouseholdDisplayOverrides,
	submitCatalogRow,
	upsertTaxonomyRecord,
	type TaxonomyCommandContext,
	type TaxonomyDraft,
	type TaxonomyEditableRecordMap
} from '$lib/client/taxonomy/index.js';
import {
	getFoodAliases,
	getUnitAliases,
	readFoodAliases,
	readUnitAliases
} from '$lib/client/taxonomy/alias-names.js';
import {
	convertQuantity,
	fromBaseQuantity,
	toBaseQuantity
} from '$lib/domain/taxonomy/conversion.js';
import {
	GLOBAL_FOOD_ALIAS_SEED,
	GLOBAL_UNIT_ALIAS_SEED
} from '$lib/domain/taxonomy/global-seed.js';
import { GLOBAL_TAXONOMY_SEED_VERSION } from '$lib/domain/taxonomy/seed/version.js';
import {
	FoodAliasSchema,
	HouseholdFoodDisplayPreferenceSchema,
	type Food,
	type TaxonomyEditableEntityKind
} from '$lib/domain/taxonomy/schema.js';
import { displayIngredients } from '$lib/recipes/ingredient-display.js';
import { createRecipeReader, SHIPPED_CATALOG } from '$lib/recipes/source-normalization.js';
import {
	bindIngredientCatalog,
	ingredientCatalogStore,
	type IngredientCatalog
} from '$lib/stores/ingredient-catalog.js';

import { joinHousehold, signIn } from '../fixtures/local-member.js';

const databases: MaalDatabase[] = [];
const databaseNames = new Set<string>();

const openDatabase = async (): Promise<MaalDatabase> => {
	const database = await openMaalDatabase(`taxonomy-${crypto.randomUUID()}`);
	databases.push(database);
	databaseNames.add(database.name);
	await signIn(database);
	await joinHousehold(database, 'household_one');
	return database;
};

afterEach(async () => {
	for (const database of databases) database.close();
	await Promise.all([...databaseNames].map((name) => Dexie.delete(name)));
	databases.length = 0;
	databaseNames.clear();
});

const timestamp = '2026-08-21T12:00:00.000Z';

const inProduction = {
	status: 'in_production',
	source: 'ai',
	submittedByUserId: null,
	householdId: null,
	correctsId: null,
	schemaVersion: 1,
	revision: 1,
	createdAt: timestamp,
	updatedAt: timestamp,
	deletedAt: null,
	conflictClocks: {}
} as const;

const inReview = (submittedByUserId = 'user_alice') =>
	({
		status: 'in_review',
		source: 'community',
		submittedByUserId,
		householdId: null,
		correctsId: null
	}) as const;

const tomatoAlias = {
	...inProduction,
	id: 'food_alias_tomatoes_en',
	foodId: 'tomatoes',
	alias: 'tomatoes',
	pluralAlias: null,
	locale: 'en-US',
	sourceDomain: null,
	defaultForLocale: true,
	defaultMeasureUnitId: 'grams',
	defaultMeasureBaseUnitId: 'grams'
} as const;

const addFoodFixture = async (database: MaalDatabase): Promise<void> => {
	await database.foods.put({
		...inProduction,
		id: 'tomatoes',
		defaultMeasureUnitId: 'grams',
		defaultMeasureBaseUnitId: 'grams',
		mergedIntoId: null
	});
	await database.foodAliases.put(tomatoAlias);
};

const foodAlias = (alias: string, locale = 'en-US') => ({
	foodId: 'tomatoes',
	alias,
	pluralAlias: null,
	locale,
	sourceDomain: null,
	defaultForLocale: false,
	defaultMeasureUnitId: null,
	defaultMeasureBaseUnitId: null
});

const commandContext = (database: MaalDatabase): TaxonomyCommandContext => ({
	database,
	authSlotId: 'slot-alice',
	originDeviceId: uuidv7(),
	occurredAt: timestamp
});

describe('global taxonomy seed', () => {
	test('installs the complete versioned prototype unit families and localized aliases idempotently', async () => {
		const database = await openDatabase();

		await expect(database.units.get('fahrenheit')).resolves.toMatchObject({
			id: 'fahrenheit',
			status: 'in_production',
			baseUnitId: 'celsius',
			toBaseFactor: 0.555555555555556,
			toBaseOffset: -17.7777777777778
		});
		const names = await readUnitAliases(database);
		expect(names.find((row) => row.alias === 'teentje' && row.locale === 'nl-NL')).toMatchObject({
			unitId: 'cloves',
			baseUnitId: 'cloves',
			locale: 'nl-NL',
			pluralAlias: 'teentjes',
			sourceDomain: null,
			defaultForLocale: false
		});
		await expect(database.meta.get('taxonomySeedVersion')).resolves.toMatchObject({
			value: GLOBAL_TAXONOMY_SEED_VERSION
		});

		database.close();
		const reopened = await openMaalDatabase(database.name.slice('maal-v2:'.length));
		databases.push(reopened);
		await expect(readUnitAliases(reopened)).resolves.toEqual(names);
	});

	test('a device with the first seed gets the foods and keeps what someone added', async () => {
		const database = await openDatabase();
		const own = await submitCatalogRow(commandContext(database), 'food', {
			submittedByUserId: 'user_alice',
			defaultMeasureUnitId: null,
			defaultMeasureBaseUnitId: null,
			mergedIntoId: null
		});
		// The first seed had 40 units with English and Dutch names, and no foods.
		await database.foods.filter((row) => row.status === 'in_production').delete();
		await database.foodNames.clear();
		await database.foodWeights.clear();
		await database.units.delete('metric_cups');
		await database.meta.put({ key: 'taxonomySeedVersion', value: 1, updatedAt: timestamp });
		database.close();

		const updated = await openMaalDatabase(database.name.slice('maal-v2:'.length));
		databases.push(updated);
		await expect(updated.units.get('metric_cups')).resolves.toMatchObject({ toBaseFactor: 250 });
		await expect(updated.foods.get('garlic')).resolves.toMatchObject({
			status: 'in_production',
			defaultMeasureUnitId: 'cloves'
		});
		await expect(getFoodAliases(updated, ['food_alias_seed_nl_garlic_0'])).resolves.toMatchObject([
			{ alias: 'knoflook', foodId: 'garlic' }
		]);
		await expect(updated.foods.get(own.id)).resolves.toEqual(own);
	});

	test('a tab with an older app keeps the names that a newer one installed', async () => {
		const database = await openDatabase();
		await database.foodNames.put({ language: 'nl', locales: { nl: { garlic: 'look | knof' } } });
		await database.meta.put({
			key: 'taxonomySeedVersion',
			value: GLOBAL_TAXONOMY_SEED_VERSION + 1,
			updatedAt: timestamp
		});
		database.close();

		const older = await openMaalDatabase(database.name.slice('maal-v2:'.length));
		databases.push(older);
		await expect(getFoodAliases(older, ['food_alias_seed_nl_garlic_1'])).resolves.toMatchObject([
			{ alias: 'knof' }
		]);
	});

	test('a device with a row per shipped name keeps every name and preference', async () => {
		const environment = `taxonomy-${crypto.randomUUID()}`;
		const before = new Dexie(getMaalDatabaseName(environment));
		databaseNames.add(before.name);
		before.version(2).stores({
			meta: '&key',
			foodAliases: '&id,submittedByUserId',
			unitAliases: '&id,submittedByUserId',
			householdFoodDisplayPreferences: '&id,&[householdId+foodId+locale],householdId',
			householdUnitDisplayPreferences: '&id,&[householdId+locale+preferredUnitId],householdId'
		});
		const own = {
			...inProduction,
			...inReview(),
			...foodAlias('teentje geluk', 'nl'),
			id: uuidv7(),
			foodId: 'garlic'
		};
		const kept = {
			...own,
			id: uuidv7(),
			alias: 'onze look',
			submittedByUserId: null,
			householdId: 'household_one'
		};
		const correction = {
			...own,
			id: uuidv7(),
			alias: 'knoflookje',
			correctsId: 'food_alias_seed_nl_garlic_0'
		};
		const ownUnit = {
			...inProduction,
			...inReview(),
			id: uuidv7(),
			unitId: 'cloves',
			baseUnitId: 'cloves',
			alias: 'partje',
			pluralAlias: null,
			locale: 'nl',
			sourceDomain: null,
			defaultForLocale: false
		};
		const unitCorrection = {
			...ownUnit,
			id: uuidv7(),
			alias: 'teentjes!',
			correctsId: 'unit_alias_seed_nl_nl_cloves_1'
		};
		const stored = {
			householdId: 'household_one',
			schemaVersion: 1,
			revision: 1,
			createdAt: timestamp,
			updatedAt: timestamp,
			deletedAt: null,
			conflictClocks: {}
		};
		const preference = {
			...stored,
			id: uuidv7(),
			foodId: 'garlic',
			locale: 'nl-BE',
			preferredFoodAliasId: 'food_alias_seed_nl_be_garlic_0',
			preferredMeasureUnitId: 'cloves',
			preferredMeasureBaseUnitId: 'cloves'
		};
		const unitPreference = {
			...stored,
			id: uuidv7(),
			baseUnitId: 'cloves',
			locale: 'nl-BE',
			preferredUnitId: 'cloves',
			preferredUnitAliasId: 'unit_alias_seed_nl_nl_cloves_1'
		};
		await before.table('meta').put({ key: 'taxonomySeedVersion', value: 2, updatedAt: timestamp });
		await before.table('foodAliases').bulkPut([...GLOBAL_FOOD_ALIAS_SEED, own, kept, correction]);
		await before.table('unitAliases').bulkPut([...GLOBAL_UNIT_ALIAS_SEED, ownUnit, unitCorrection]);
		await before.table('householdFoodDisplayPreferences').put(preference);
		await before.table('householdUnitDisplayPreferences').put(unitPreference);
		before.close();

		const updated = await openMaalDatabase(environment, { waitForCatalog: false });
		databases.push(updated);
		// The names show at once, before the units and foods are installed again.
		await expect(getFoodAliases(updated, [preference.preferredFoodAliasId])).resolves.toMatchObject(
			[{ alias: 'look' }]
		);
		await expect(
			getUnitAliases(updated, [unitPreference.preferredUnitAliasId])
		).resolves.toMatchObject([{ alias: 'teentje' }]);

		await catalogReady(updated);

		const { foods, unitLabels } = await loadEffectiveTaxonomyPreferences(updated, {
			workosUserId: 'user_alice',
			householdId: 'household_one',
			locale: 'nl-BE'
		});
		expect(foods.garlic?.name).toBe('look');
		expect(unitLabels.cloves).toMatchObject({ one: 'teentje', other: 'teentjes', chosen: true });
		await expect(updated.householdFoodDisplayPreferences.toArray()).resolves.toEqual([preference]);
		await expect(updated.householdUnitDisplayPreferences.toArray()).resolves.toEqual([
			unitPreference
		]);
		const byId = <T extends { id: string }>(rows: readonly T[]) =>
			rows.toSorted((left, right) => (left.id < right.id ? -1 : 1));
		expect(byId(await updated.foodAliases.toArray())).toEqual(byId([own, kept, correction]));
		expect(byId(await readFoodAliases(updated))).toEqual(
			byId([...GLOBAL_FOOD_ALIAS_SEED, own, kept, correction])
		);
		expect(byId(await updated.unitAliases.toArray())).toEqual(byId([ownUnit, unitCorrection]));
		expect(byId(await readUnitAliases(updated))).toEqual(
			byId([...GLOBAL_UNIT_ALIAS_SEED, ownUnit, unitCorrection])
		);
	});
});

describe('Effect taxonomy contracts', () => {
	test('enforces paired references, domain defaults, and corrections in review', () => {
		const baseAlias = {
			...inProduction,
			id: uuidv7(),
			foodId: 'tomatoes',
			alias: 'tomato',
			pluralAlias: null,
			locale: 'en-US',
			sourceDomain: null,
			defaultForLocale: false,
			defaultMeasureUnitId: null,
			defaultMeasureBaseUnitId: null
		};
		expect(Schema.decodeUnknownSync(FoodAliasSchema)(baseAlias)).toEqual(baseAlias);
		expect(() =>
			Schema.decodeUnknownSync(FoodAliasSchema)({
				...baseAlias,
				sourceDomain: 'recipes.example',
				defaultForLocale: true
			})
		).toThrow();
		expect(() =>
			Schema.decodeUnknownSync(FoodAliasSchema)({
				...baseAlias,
				defaultMeasureUnitId: 'grams'
			})
		).toThrow();
		expect(() =>
			Schema.decodeUnknownSync(FoodAliasSchema)({
				...baseAlias,
				correctsId: 'food_alias_tomatoes_en'
			})
		).toThrow();
		expect(() =>
			Schema.decodeUnknownSync(HouseholdFoodDisplayPreferenceSchema)({
				id: uuidv7(),
				householdId: 'household_one',
				foodId: 'tomatoes',
				locale: 'en-US',
				preferredFoodAliasId: null,
				preferredMeasureUnitId: 'kilograms',
				preferredMeasureBaseUnitId: null,
				schemaVersion: 1,
				revision: 1,
				createdAt: timestamp,
				updatedAt: timestamp,
				deletedAt: null,
				conflictClocks: {}
			})
		).toThrow();
	});
});

describe('offline taxonomy commands and lossless round trips', () => {
	test('writes every editable row family with its outbox mutation and survives a D1-shaped JSON round trip', async () => {
		const database = await openDatabase();
		const replica = await openDatabase();
		await addFoodFixture(database);
		const context = commandContext(database);
		const foodAliasId = uuidv7();
		const unitAliasId = uuidv7();
		const foodId = uuidv7();
		const fixtures: {
			[K in TaxonomyEditableEntityKind]: TaxonomyDraft<TaxonomyEditableRecordMap[K]>;
		} = {
			unit: {
				...inReview(),
				id: uuidv7(),
				baseUnitId: 'grams',
				toBaseFactor: 0.5,
				toBaseOffset: 0.25
			},
			unitAlias: {
				...inReview(),
				id: unitAliasId,
				unitId: 'kilograms',
				baseUnitId: 'grams',
				alias: 'kilo bag',
				pluralAlias: 'kilo bags',
				locale: 'en-NL',
				sourceDomain: 'recipes.example',
				defaultForLocale: false
			},
			food: {
				...inReview(),
				id: foodId,
				defaultMeasureUnitId: null,
				defaultMeasureBaseUnitId: null,
				mergedIntoId: null
			},
			foodAlias: {
				...inReview(),
				id: foodAliasId,
				foodId: 'tomatoes',
				alias: 'pomodoro',
				pluralAlias: 'pomodori',
				locale: 'it-IT',
				sourceDomain: 'recipes.example',
				defaultForLocale: false,
				defaultMeasureUnitId: 'kilograms',
				defaultMeasureBaseUnitId: 'grams'
			},
			foodWeight: { ...inReview(), id: uuidv7(), foodId, unitId: 'cups', grams: 120 },
			userFoodPreference: {
				id: uuidv7(),
				workosUserId: 'user_alice',
				foodId: 'tomatoes',
				preference: 'favourite',
				reason: 'Sunday sauce'
			},
			userFoodDisplayPreference: {
				id: uuidv7(),
				workosUserId: 'user_alice',
				foodId: 'tomatoes',
				locale: 'it-IT',
				preferredFoodAliasId: foodAliasId,
				preferredMeasureUnitId: 'kilograms',
				preferredMeasureBaseUnitId: 'grams'
			},
			householdFoodDisplayPreference: {
				id: uuidv7(),
				householdId: 'household_one',
				foodId: 'tomatoes',
				locale: 'nl-NL',
				preferredFoodAliasId: foodAliasId,
				preferredMeasureUnitId: null,
				preferredMeasureBaseUnitId: null
			},
			userUnitDisplayPreference: {
				id: uuidv7(),
				workosUserId: 'user_alice',
				baseUnitId: 'grams',
				locale: 'en-NL',
				preferredUnitId: 'kilograms',
				preferredUnitAliasId: unitAliasId
			},
			householdUnitDisplayPreference: {
				id: uuidv7(),
				householdId: 'household_one',
				baseUnitId: 'grams',
				locale: 'nl-NL',
				preferredUnitId: 'kilograms',
				preferredUnitAliasId: unitAliasId
			}
		};

		const storeByKind: Record<TaxonomyEditableEntityKind, string> = {
			unit: 'units',
			unitAlias: 'unitAliases',
			food: 'foods',
			foodAlias: 'foodAliases',
			foodWeight: 'foodWeights',
			userFoodPreference: 'userFoodPreferences',
			userFoodDisplayPreference: 'userFoodDisplayPreferences',
			householdFoodDisplayPreference: 'householdFoodDisplayPreferences',
			userUnitDisplayPreference: 'userUnitDisplayPreferences',
			householdUnitDisplayPreference: 'householdUnitDisplayPreferences'
		};
		const records = new Map<
			TaxonomyEditableEntityKind,
			TaxonomyEditableRecordMap[TaxonomyEditableEntityKind]
		>();
		for (const kind of Object.keys(fixtures) as TaxonomyEditableEntityKind[]) {
			const record = await upsertTaxonomyRecord(context, kind, fixtures[kind] as never);
			records.set(kind, record);
		}

		expect(await database.outbox.count()).toBe(Object.keys(fixtures).length);
		for (const [kind, record] of records) {
			const d1Json = JSON.stringify(encodeTaxonomyRecord(kind, record as never));
			const restored = decodeTaxonomyRecord(kind, JSON.parse(d1Json));
			expect(restored).toEqual(record);
			await replica.table(storeByKind[kind]).put(restored);
			await expect(replica.table(storeByKind[kind]).get(record.id)).resolves.toEqual(record);
		}
		const mutation = await database.outbox.filter((row) => row.entityKind === 'foodAlias').first();
		expect(mutation).toMatchObject({
			scopeKind: 'user',
			scopeId: 'user_alice',
			payload: {
				sourceDomain: 'recipes.example',
				status: 'in_review',
				defaultMeasureUnitId: 'kilograms',
				defaultMeasureBaseUnitId: 'grams'
			}
		});
	});

	test('rejects broken composite references and preserves atomicity', async () => {
		const database = await openDatabase();
		await addFoodFixture(database);

		await expect(
			submitCatalogRow(commandContext(database), 'foodAlias', {
				submittedByUserId: 'user_alice',
				...foodAlias('broken'),
				defaultMeasureUnitId: 'kilograms',
				defaultMeasureBaseUnitId: 'milliliters'
			})
		).rejects.toMatchObject({ _tag: 'TaxonomyInvariantError' });
		await expect(
			database.foodAliases.filter((row) => row.status === 'in_review').count()
		).resolves.toBe(0);
		await expect(database.outbox.count()).resolves.toBe(0);
	});

	test('refuses to change a row in production from a device', async () => {
		const database = await openDatabase();
		await addFoodFixture(database);
		await expect(
			upsertTaxonomyRecord(commandContext(database), 'foodAlias', {
				...inReview(),
				...foodAlias('love apples'),
				id: 'food_alias_tomatoes_en'
			})
		).rejects.toMatchObject({ _tag: 'TaxonomyInvariantError' });
		await expect(database.foodAliases.get('food_alias_tomatoes_en')).resolves.toMatchObject({
			alias: 'tomatoes'
		});
	});
});

describe('query-time resolution and affine conversion', () => {
	test('derives user over household preferences without storing an effective cache', async () => {
		const database = await openDatabase();
		await addFoodFixture(database);
		const context = commandContext(database);
		const [householdAlias, userAlias] = [
			await submitCatalogRow(context, 'foodAlias', {
				submittedByUserId: 'user_alice',
				...foodAlias('tomaatjes', 'nl-NL')
			}),
			await submitCatalogRow(context, 'foodAlias', {
				submittedByUserId: 'user_alice',
				...foodAlias('mijn tomaat', 'nl-NL')
			})
		];
		await upsertTaxonomyRecord(context, 'householdFoodDisplayPreference', {
			id: uuidv7(),
			householdId: 'household_one',
			foodId: 'tomatoes',
			locale: 'nl-NL',
			preferredFoodAliasId: householdAlias.id,
			preferredMeasureUnitId: null,
			preferredMeasureBaseUnitId: null
		});
		const userDisplay = await upsertTaxonomyRecord(context, 'userFoodDisplayPreference', {
			id: uuidv7(),
			workosUserId: 'user_alice',
			foodId: 'tomatoes',
			locale: 'nl-NL',
			preferredFoodAliasId: userAlias.id,
			preferredMeasureUnitId: null,
			preferredMeasureBaseUnitId: null
		});

		const effective = await loadEffectiveTaxonomyPreferences(database, {
			workosUserId: 'user_alice',
			householdId: 'household_one',
			locale: 'nl-NL'
		});
		expect(effective.foods.tomatoes?.name).toBe('mijn tomaat');
		expect(Object.keys(await database.uiState.toArray())).not.toContain('effectiveTaxonomy');

		await deleteTaxonomyRecord(context, 'userFoodDisplayPreference', userDisplay.id);
		const householdFallback = await loadEffectiveTaxonomyPreferences(database, {
			workosUserId: 'user_alice',
			householdId: 'household_one',
			locale: 'nl-NL'
		});
		expect(householdFallback.foods.tomatoes?.name).toBe('tomaatjes');
	});

	test('applies factor and offset in both directions and rejects cross-family conversion', async () => {
		const database = await openDatabase();
		const celsius = (await database.units.get('celsius'))!;
		const fahrenheit = (await database.units.get('fahrenheit'))!;
		const grams = (await database.units.get('grams'))!;

		expect(toBaseQuantity(212, fahrenheit)).toBeCloseTo(100);
		expect(fromBaseQuantity(100, fahrenheit)).toBeCloseTo(212);
		expect(convertQuantity(212, fahrenheit, celsius)).toBeCloseTo(100);
		expect(() => convertQuantity(1, grams, celsius)).toThrowError(
			/Units from different base families/
		);
	});

	test('emits Dexie preference changes through the preserved live-query UI seam', async () => {
		const database = await openDatabase();
		await addFoodFixture(database);
		const values: string[] = [];
		const live = createTaxonomyPreferencesLiveQuery(database, {
			workosUserId: 'user_alice',
			householdId: 'household_one',
			locale: 'en-US'
		});
		const unsubscribe = live.subscribe((value) => {
			values.push(value.foodPreferences.tomatoes?.preference ?? 'unset');
		});

		await upsertTaxonomyRecord(commandContext(database), 'userFoodPreference', {
			id: uuidv7(),
			workosUserId: 'user_alice',
			foodId: 'tomatoes',
			preference: 'dislike',
			reason: 'Too acidic'
		});
		await expect.poll(() => values.at(-1)).toBe('dislike');
		expect(get(live).foodPreferences.tomatoes).toEqual({
			preference: 'dislike',
			reason: 'Too acidic'
		});
		unsubscribe();
	});
});

describe('prototype display compatibility', () => {
	test('edits the household override rows offline through the prototype view shape', async () => {
		const database = await openDatabase();
		await addFoodFixture(database);
		const context = commandContext(database);
		const params = {
			workosUserId: 'user_alice',
			householdId: 'household_one',
			locale: 'en-US'
		};
		const live = createHouseholdTaxonomyEditorLiveQuery(database, params);
		const updates: string[] = [];
		const unsubscribe = live.subscribe((view) => {
			updates.push(view.displayOverrideRows.preferredTemperatureUnit ?? 'unset');
		});
		await expect(
			saveHouseholdDisplayOverrides(context, params, {
				preferredMassUnit: '',
				preferredVolumeUnit: 'ml',
				preferredTemperatureUnit: '°C',
				unitOverrides: [],
				ingredientOverrides: []
			})
		).rejects.toMatchObject({ _tag: 'TaxonomyInvariantError' });
		await expect(database.outbox.count()).resolves.toBe(0);

		await saveHouseholdDisplayOverrides(context, params, {
			preferredMassUnit: 'lb',
			preferredVolumeUnit: 'cup',
			preferredTemperatureUnit: '°F',
			unitOverrides: [{ baseUnit: 'each', preferredUnitAlias: 'portion' }],
			ingredientOverrides: [
				{
					baseFood: 'tomatoes',
					preferredFoodAlias: 'love apples',
					preferredMeasureUnit: 'kilograms'
				}
			]
		});

		await expect.poll(() => updates.at(-1)).toBe('°F');
		const rows = await loadDisplayOverrideRows(database, params.householdId, params.locale);
		expect(rows).toMatchObject({
			preferredMassUnit: 'lb',
			preferredVolumeUnit: 'cup',
			preferredTemperatureUnit: '°F',
			unitOverrides: [{ baseUnit: 'each', preferredUnitAlias: 'portion' }],
			ingredientOverrides: [
				{
					baseFood: 'tomatoes',
					preferredFoodAlias: 'love apples',
					preferredMeasureUnit: 'kilograms'
				}
			]
		});
		// A name nobody has used yet goes into review; it never becomes the household's own.
		await expect(
			database.unitAliases.where('submittedByUserId').equals('user_alice').toArray()
		).resolves.toMatchObject([{ alias: 'portion', status: 'in_review' }]);
		await expect(
			database.foodAliases.where('submittedByUserId').equals('user_alice').toArray()
		).resolves.toMatchObject([{ alias: 'love apples', status: 'in_review' }]);
		await expect(database.outbox.count()).resolves.toBe(7);

		await saveHouseholdDisplayOverrides(context, params, {
			preferredMassUnit: 'lb',
			preferredVolumeUnit: 'cup',
			preferredTemperatureUnit: '°F',
			unitOverrides: [],
			ingredientOverrides: []
		});
		const removedRows = await loadDisplayOverrideRows(database, params.householdId, params.locale);
		expect(removedRows.unitOverrides).toEqual([]);
		expect(removedRows.ingredientOverrides).toEqual([]);
		await expect(
			database.householdUnitDisplayPreferences.filter((row) => row.deletedAt !== null).count()
		).resolves.toBe(1);
		await expect(
			database.householdFoodDisplayPreferences.filter((row) => row.deletedAt !== null).count()
		).resolves.toBe(1);
		unsubscribe();
	});

	test('changing the weight unit replaces the household’s old one', async () => {
		const database = await openDatabase();
		const context = commandContext(database);
		const params = {
			workosUserId: 'user_alice',
			householdId: 'household_one',
			locale: 'en-US'
		};
		const save = (preferredMassUnit: string) =>
			saveHouseholdDisplayOverrides(context, params, {
				preferredMassUnit,
				preferredVolumeUnit: 'ml',
				preferredTemperatureUnit: '°C',
				unitOverrides: [],
				ingredientOverrides: []
			});
		await save('lb');
		await save('oz');
		await expect(
			loadDisplayOverrideRows(database, params.householdId, params.locale)
		).resolves.toMatchObject({ preferredMassUnit: 'oz' });
		await expect(
			database.householdUnitDisplayPreferences
				.filter((row) => row.baseUnitId === 'grams' && row.deletedAt === null)
				.count()
		).resolves.toBe(1);
	});

	test('choosing a name the household keeps never shares it, whatever language it is in', async () => {
		const database = await openDatabase();
		const context = commandContext(database);
		const params = {
			workosUserId: 'user_alice',
			householdId: 'household_one',
			locale: 'en-US'
		};
		await addName(context, {
			target: { kind: 'unit', id: 'grams' },
			name: 'oma-gram',
			locale: 'nl-NL',
			submittedByUserId: params.workosUserId,
			keptBy: params.householdId
		});

		await saveHouseholdDisplayOverrides(context, params, {
			preferredMassUnit: 'oma-gram',
			preferredVolumeUnit: 'ml',
			preferredTemperatureUnit: '°C',
			unitOverrides: [],
			ingredientOverrides: []
		});

		const named = await database.unitAliases.filter(({ alias }) => alias === 'oma-gram').toArray();
		expect(named).toMatchObject([{ householdId: 'household_one', submittedByUserId: null }]);
		await expect(
			loadDisplayOverrideRows(database, params.householdId, params.locale)
		).resolves.toMatchObject({ preferredMassUnit: 'oma-gram' });
	});

	test('changing the weight unit keeps every volume unit the household uses', async () => {
		const database = await openDatabase();
		const context = commandContext(database);
		const params = {
			workosUserId: 'user_alice',
			householdId: 'household_one',
			locale: 'en-US'
		};
		const settings = {
			preferredMassUnit: 'lb',
			preferredVolumeUnit: 'ml',
			preferredTemperatureUnit: '°C',
			unitOverrides: [],
			ingredientOverrides: []
		};
		await saveHouseholdDisplayOverrides(context, params, settings);
		await upsertTaxonomyRecord(context, 'householdUnitDisplayPreference', {
			id: uuidv7(),
			householdId: 'household_one',
			baseUnitId: 'milliliters',
			locale: 'en-US',
			preferredUnitId: 'cups',
			preferredUnitAliasId: (await readUnitAliases(database)).find(
				(row) => row.unitId === 'cups' && row.locale === 'en-US'
			)!.id
		});

		const shown = await loadDisplayOverrideRows(database, params.householdId, params.locale);
		await saveHouseholdDisplayOverrides(context, params, {
			...settings,
			preferredMassUnit: 'oz',
			preferredVolumeUnit: shown.preferredVolumeUnit!
		});

		const inUse = await database.householdUnitDisplayPreferences
			.filter((row) => row.baseUnitId === 'milliliters' && row.deletedAt === null)
			.toArray();
		expect(inUse.map(({ preferredUnitId }) => preferredUnitId).toSorted()).toEqual([
			'cups',
			'milliliters'
		]);

		// Picking the unit the form was not showing replaces the one it was.
		const other = shown.preferredVolumeUnit === 'ml' ? 'cup' : 'ml';
		await saveHouseholdDisplayOverrides(context, params, {
			...settings,
			preferredMassUnit: 'oz',
			preferredVolumeUnit: other
		});
		await expect(
			loadDisplayOverrideRows(database, params.householdId, params.locale)
		).resolves.toMatchObject({ preferredVolumeUnit: other });
	});

	test('weight, volume, and temperature cannot be set a second time as an override', async () => {
		const database = await openDatabase();
		const params = {
			workosUserId: 'user_alice',
			householdId: 'household_one',
			locale: 'en-US'
		};
		const { baseUnitOptions } = await loadUnitOptions(database, params);
		const offered = baseUnitOptions.map(({ value }) => value);
		expect(offered).toContain('each');
		expect(offered).not.toContain('milliliters');

		await expect(
			saveHouseholdDisplayOverrides(commandContext(database), params, {
				preferredMassUnit: 'lb',
				preferredVolumeUnit: 'ml',
				preferredTemperatureUnit: '°C',
				unitOverrides: [{ baseUnit: 'milliliters', preferredUnitAlias: 'cup' }],
				ingredientOverrides: []
			})
		).rejects.toMatchObject({ _tag: 'TaxonomyInvariantError' });
		await expect(database.outbox.count()).resolves.toBe(0);
	});

	test('saving another setting keeps names whose submitter has left', async () => {
		const database = await openDatabase();
		await addFoodFixture(database);
		const settings = {
			preferredMassUnit: 'house gram',
			preferredVolumeUnit: 'ml',
			preferredTemperatureUnit: '°C',
			unitOverrides: [],
			ingredientOverrides: [
				{
					baseFood: 'tomatoes',
					preferredFoodAlias: 'love apples',
					preferredMeasureUnit: 'grams'
				}
			]
		};
		const save = (workosUserId: string, change: Partial<typeof settings> = {}) =>
			saveHouseholdDisplayOverrides(
				commandContext(database),
				{ workosUserId, householdId: 'household_one', locale: 'en-US' },
				{ ...settings, ...change }
			);
		await save('user_alice');

		// Alice is not a member of the household on this device, so Bob cannot pick her names anew.
		await save('user_bob', {
			preferredVolumeUnit: 'cup',
			ingredientOverrides: [
				{ ...settings.ingredientOverrides[0]!, preferredMeasureUnit: 'kilograms' }
			]
		});

		await expect(
			database.foodAliases.where('submittedByUserId').equals('user_bob').count()
		).resolves.toBe(0);
		await expect(
			database.unitAliases.where('submittedByUserId').equals('user_bob').count()
		).resolves.toBe(0);
		await expect(
			loadDisplayOverrideRows(database, 'household_one', 'en-US')
		).resolves.toMatchObject({
			preferredMassUnit: 'house gram',
			ingredientOverrides: [
				{ preferredFoodAlias: 'love apples', preferredMeasureUnit: 'kilograms' }
			]
		});
	});

	test('a name someone outside the household has in review is not used for it', async () => {
		const database = await openDatabase();
		const save = (workosUserId: string, householdId: string) =>
			saveHouseholdDisplayOverrides(
				commandContext(database),
				{ workosUserId, householdId, locale: 'en-US' },
				{
					preferredMassUnit: 'house gram',
					preferredVolumeUnit: 'ml',
					preferredTemperatureUnit: '°C',
					unitOverrides: [],
					ingredientOverrides: []
				}
			);
		await save('user_alice', 'household_one');
		await signIn(database, 'slot-alice', 'user_carol');
		await joinHousehold(database, 'household_two', 'user_carol');
		await save('user_carol', 'household_two');

		const names = await database.unitAliases.filter((row) => row.alias === 'house gram').toArray();
		expect(names.map(({ submittedByUserId }) => submittedByUserId).toSorted()).toEqual([
			'user_alice',
			'user_carol'
		]);
	});

	test('only someone who may change the household’s meals can keep an entry in it', async () => {
		const database = await openDatabase();
		await database.profiles.put({
			profileId: 'profile_alice',
			workosUserId: 'user_alice',
			displayName: 'Alice',
			email: 'alice@example.test',
			profilePictureUrl: null,
			locale: 'en-US',
			timezone: 'Europe/Amsterdam',
			pinSalt: null,
			pinVerifier: null,
			lockPolicy: 'none',
			lastUsedAt: timestamp,
			authState: 'authenticated'
		});
		await database.households.put({
			householdId: 'household_one',
			name: 'One',
			locale: 'en-US',
			timezone: 'Europe/Amsterdam',
			weekStartsOn: 1,
			defaultPlannedYield: 4,
			preferredDinnerTime: '18:00',
			stalenessThresholdMinutes: 180,
			createdByUserId: null,
			deletionState: 'active',
			localOnly: false,
			schemaVersion: 1,
			revision: 1,
			createdAt: timestamp,
			updatedAt: timestamp,
			deletedAt: null,
			conflictClocks: {}
		});
		await database.memberships.update('household_one:user_alice', {
			permissions: ['recipes:read', 'recipes:write', 'meals:read']
		});
		await database.uiState.bulkPut([
			{ key: 'activeProfileId', value: 'profile_alice' },
			{ key: 'activeHouseholdId:profile_alice', value: 'household_one' }
		]);
		const unbind = bindIngredientCatalog(database);
		const closeEditor = ingredientCatalogStore.subscribe(() => {});

		await expect.poll(() => get(ingredientCatalogStore).addFood).not.toBeNull();
		expect(get(ingredientCatalogStore).canKeep).toBe(false);
		await database.memberships.update('household_one:user_alice', {
			permissions: ['meals:read', 'meals:write']
		});
		await expect.poll(() => get(ingredientCatalogStore).canKeep).toBe(true);
		closeEditor();
		unbind();
	});

	test('a unit can be added while the foods install, and a food once they are there to pick', async () => {
		const database = await openDatabase();
		await database.profiles.put({
			profileId: 'profile_alice',
			workosUserId: 'user_alice',
			displayName: 'Alice',
			email: 'alice@example.test',
			profilePictureUrl: null,
			locale: 'en-US',
			timezone: 'Europe/Amsterdam',
			pinSalt: null,
			pinVerifier: null,
			lockPolicy: 'none',
			lastUsedAt: timestamp,
			authState: 'authenticated'
		});
		await database.uiState.put({ key: 'activeProfileId', value: 'profile_alice' });
		// As on a device that opens an editor before the foods are installed.
		await Promise.all([database.foods.clear(), database.foodNames.clear()]);
		await database.meta.delete('taxonomySeedVersion');
		const downloaded = Promise.withResolvers<void>();
		const install = database.foods.bulkPut.bind(database.foods);
		vi.spyOn(database.foods, 'bulkPut').mockImplementation(((rows: Food[]) =>
			Dexie.Promise.resolve(downloaded.promise).then(() =>
				install(rows)
			)) as typeof database.foods.bulkPut);
		const unbind = bindIngredientCatalog(database);
		const seen: IngredientCatalog[] = [];
		const closeEditor = ingredientCatalogStore.subscribe((catalog) => seen.push(catalog));

		await expect.poll(() => get(ingredientCatalogStore).addUnit).not.toBeNull();
		expect(get(ingredientCatalogStore)).toMatchObject({ foods: [], addFood: null });
		// A batch of foods that is being written does not hold the unit up.
		const written = Promise.withResolvers<void>();
		const batch = database.transaction('rw', [database.foods, database.foodNames], () =>
			Dexie.waitFor(written.promise)
		);
		const mug = await get(ingredientCatalogStore).addUnit!({
			name: 'mug',
			householdOnly: false,
			size: { quantity: 300, unitId: 'milliliters' }
		});
		written.resolve();
		await batch;
		await expect(database.units.get(mug)).resolves.toMatchObject({ status: 'in_review' });

		downloaded.resolve();
		await expect.poll(() => get(ingredientCatalogStore).addFood).not.toBeNull();
		const first = seen.find(({ addFood }) => addFood !== null)!;
		expect(first.foods).toContainEqual(
			expect.objectContaining({
				value: 'flour',
				label: 'all-purpose flour',
				keywords: expect.arrayContaining(['flour'])
			})
		);
		closeEditor();
		unbind();
	});

	test('a unit one household keeps converts there, and shows the recipe’s words elsewhere', async () => {
		const database = await openDatabase();
		await joinHousehold(database, 'household_two');
		const added = { locale: 'en-NL', submittedByUserId: 'user_alice', keptBy: 'household_one' };
		const context = commandContext(database);
		const mug = await addUnit(context, {
			...added,
			name: 'mug',
			size: { quantity: 300, unitId: 'milliliters' }
		});
		const glug = await addUnit(context, { ...added, name: 'glug', size: null });
		const line = (unit: string, unitId: string) => ({
			originalText: `2 ${unit} water`,
			sourceUnitLabel: unit,
			sourceFoodLabel: 'water',
			foodId: null,
			quantity: 2,
			quantityMax: null,
			unitId
		});
		const shown = async (householdId: string) =>
			displayIngredients([line('mug', mug), line('glug', glug)], {
				preferences: await loadEffectiveTaxonomyPreferences(database, {
					workosUserId: 'user_alice',
					householdId,
					locale: 'en-NL'
				}),
				language: 'en'
			});

		expect(await shown('household_one')).toEqual(['600 ml water', '2 glug water']);
		expect(await shown('household_two')).toEqual(['2 mug water', '2 glug water']);
	});

	test('offers a food in review to its submitter’s household only', async () => {
		const database = await openDatabase();
		await addFoodFixture(database);
		const food = await submitCatalogRow(commandContext(database), 'food', {
			submittedByUserId: 'user_alice',
			defaultMeasureUnitId: null,
			defaultMeasureBaseUnitId: null,
			mergedIntoId: null
		});
		for (const [workosUserId, householdId] of [
			['user_alice', 'household_one'],
			['user_bob', 'household_one'],
			['user_carol', 'household_two']
		] as const) {
			await joinHousehold(database, householdId, workosUserId);
		}
		const offered = async (workosUserId: string, householdId: string) =>
			(
				await loadFoodOptions(database, { workosUserId, householdId, locale: 'en-US' })
			).foodOptions.map(({ value }) => value);

		expect(await offered('user_bob', 'household_one')).toContain(food.id);
		expect(await offered('user_carol', 'household_two')).toContain('tomatoes');
		expect(await offered('user_carol', 'household_two')).not.toContain(food.id);

		// Someone removed from the household keeps an old copy of it on this device.
		await database.memberships.update('household_one:user_bob', { status: 'detached' });
		expect(await offered('user_bob', 'household_one')).not.toContain(food.id);
		await database.memberships.update('household_one:user_bob', { status: 'active' });
		await database.memberships.update('household_one:user_alice', { status: 'detached' });
		expect(await offered('user_bob', 'household_one')).not.toContain(food.id);
		expect(await offered('user_alice', 'household_one')).toContain(food.id);
	});

	test('foods can be found in the household’s language and in English, not in others', async () => {
		const database = await openDatabase();
		await database.foodNames.put({ language: 'da', locales: { da: { garlic: 'hvidløg' } } });
		await submitCatalogRow(commandContext(database), 'foodAlias', {
			submittedByUserId: 'user_alice',
			foodId: 'garlic',
			alias: 'bolletje geluk',
			pluralAlias: null,
			locale: 'nl',
			sourceDomain: null,
			defaultForLocale: false,
			defaultMeasureUnitId: null,
			defaultMeasureBaseUnitId: null
		});
		const garlicIn = async (locale: string) => {
			const { foodOptions } = await loadFoodOptions(database, {
				workosUserId: 'user_alice',
				householdId: 'household_one',
				locale
			});
			return foodOptions.find(({ value }) => value === 'garlic');
		};

		const dutch = await garlicIn('nl-NL');
		expect(dutch?.label).toBe('knoflook');
		expect(dutch?.keywords).toEqual(
			expect.arrayContaining(['bolletje geluk', 'knoflook', 'garlic'])
		);
		expect(dutch?.keywords).not.toContain('hvidløg');
		expect((await garlicIn('nl-BE'))?.label).toBe('look');
		expect((await garlicIn('en-GB'))?.label).toBe('garlic');
		expect((await garlicIn('da-DK'))?.label).toBe('hvidløg');
	});

	test('settings offer the units amounts already show in first', async () => {
		const database = await openDatabase();
		const firstChoices = async (locale: string) => {
			const options = await loadUnitOptions(database, {
				workosUserId: 'user_alice',
				householdId: 'household_one',
				locale
			});
			return [
				options.weightPresetOptions[0]?.value,
				options.volumePresetOptions[0]?.value,
				options.temperaturePresetOptions[0]?.value
			];
		};
		expect(await firstChoices('en-US')).toEqual(['oz', 'cup', '°F']);
		expect(await firstChoices('nl-NL')).toEqual(['g', 'ml', '°C']);
	});

	test('a Bokmål household gets the Norwegian names', async () => {
		const { volumePresetOptions } = await loadUnitOptions(await openDatabase(), {
			workosUserId: 'user_alice',
			householdId: 'household_one',
			locale: 'nb-NO'
		});
		expect(volumePresetOptions.map(({ value }) => value)).toContain('spiseskje');
	});

	test('units save from a form filled before the name of a chosen food was installed', async () => {
		const database = await openMaalDatabase(`taxonomy-${crypto.randomUUID()}`, {
			waitForCatalog: false
		});
		databases.push(database);
		databaseNames.add(database.name);
		// The foods never finish, so a save that waits for them never does either.
		vi.spyOn(database.foods, 'bulkPut').mockReturnValue(
			Dexie.Promise.resolve(new Promise(() => {}))
		);
		await signIn(database);
		await joinHousehold(database, 'household_one');
		const params = { workosUserId: 'user_alice', householdId: 'household_one', locale: 'en-US' };
		await database.householdFoodDisplayPreferences.put({
			id: uuidv7(),
			householdId: params.householdId,
			foodId: tomatoAlias.foodId,
			locale: params.locale,
			preferredFoodAliasId: tomatoAlias.id,
			preferredMeasureUnitId: 'grams',
			preferredMeasureBaseUnitId: 'grams',
			schemaVersion: 1,
			revision: 1,
			createdAt: timestamp,
			updatedAt: timestamp,
			deletedAt: null,
			conflictClocks: {}
		});
		const { ingredientOverrides } = await loadDisplayOverrideRows(
			database,
			params.householdId,
			params.locale
		);
		await database.foodAliases.put(tomatoAlias);

		await saveHouseholdDisplayOverrides(commandContext(database), params, {
			preferredMassUnit: 'lb',
			preferredVolumeUnit: 'cup',
			preferredTemperatureUnit: '°F',
			unitOverrides: [],
			ingredientOverrides
		});

		await expect(database.householdUnitDisplayPreferences.count()).resolves.toBe(3);
		await expect(database.householdFoodDisplayPreferences.toArray()).resolves.toMatchObject([
			{ preferredFoodAliasId: tomatoAlias.id, revision: 1, deletedAt: null }
		]);
	});

	test('shows the names a household chose for a unit and a food', async () => {
		const database = await openDatabase();
		await addFoodFixture(database);
		const params = { workosUserId: 'user_alice', householdId: 'household_one', locale: 'en-US' };
		await saveHouseholdDisplayOverrides(commandContext(database), params, {
			preferredMassUnit: 'house gram',
			preferredVolumeUnit: 'ml',
			preferredTemperatureUnit: '°C',
			unitOverrides: [{ baseUnit: 'cloves', preferredUnitAlias: 'toe' }],
			ingredientOverrides: [
				{
					baseFood: 'tomatoes',
					preferredFoodAlias: 'love apples',
					preferredMeasureUnit: 'pounds'
				}
			]
		});
		const line = (originalText: string) => {
			const reader = createRecipeReader(
				{ ...SHIPPED_CATALOG, foodAliases: [tomatoAlias] },
				{ language: 'en', lines: [originalText] }
			);
			return reader.readLine(originalText);
		};
		expect(
			displayIngredients(
				[line('900 g tomatoes, chopped'), line('1 clove garlic'), line('5 g salt')],
				{ preferences: await loadEffectiveTaxonomyPreferences(database, params), language: 'en' }
			)
		).toEqual(['2 lb love apples, chopped', '1 toe garlic', '5 house gram salt']);
	});
});
