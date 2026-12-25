import 'fake-indexeddb/auto';

import Dexie from 'dexie';
import { uuidv7 } from 'uuidv7';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';

import { openMaalDatabase, type MaalDatabase } from '$lib/client/local/database.js';
import {
	loadEffectiveTaxonomyPreferences,
	loadRecipeCatalog,
	upsertTaxonomyRecord
} from '$lib/client/taxonomy/index.js';
import { displayIngredients } from '$lib/recipes/ingredient-display.js';
import { convertInstructionTemperatures } from '$lib/recipes/instruction-temperatures.js';
import { createRecipeReader } from '$lib/recipes/source-normalization.js';

import { joinHousehold, signIn } from '../fixtures/local-member.js';

const timestamp = '2026-08-21T12:00:00.000Z';
const inProduction = {
	status: 'in_production',
	source: 'reference',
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

let database: MaalDatabase;

/** Names per food as `locale: [singular, plural]`, and grams per unit. */
const foods = {
	flour: { unit: 'grams', names: { 'en-US': ['flour'], 'nl-NL': ['bloem'] }, grams: { cups: 120 } },
	milk: {
		unit: 'milliliters',
		names: { 'en-US': ['milk'], 'nl-NL': ['melk'] },
		grams: { cups: 244 }
	},
	sugar: { unit: 'cups', names: { 'en-US': ['sugar'] }, grams: { cups: 200, tablespoons: 12.5 } },
	onion: { unit: 'each', names: { 'en-US': ['onion', 'onions'] }, grams: { each: 150 } },
	garlic: { unit: 'cloves', names: { 'en-US': ['garlic'] }, grams: { cloves: 5 } }
} as const;

beforeAll(async () => {
	database = await openMaalDatabase(`ingredient-display-${crypto.randomUUID()}`);
	// The foods below replace the shipped ones, so a corrected weight does not change these results.
	await Promise.all([
		database.foods.clear(),
		database.foodAliases.clear(),
		database.foodWeights.clear()
	]);
	for (const [id, { unit, names, grams }] of Object.entries(foods)) {
		const measure = await database.units.get(unit);
		await database.foods.put({
			...inProduction,
			id,
			defaultMeasureUnitId: unit,
			defaultMeasureBaseUnitId: measure!.baseUnitId,
			mergedIntoId: null
		});
		for (const [locale, [alias, pluralAlias]] of Object.entries(names) as [string, string[]][]) {
			await database.foodAliases.put({
				...inProduction,
				id: `alias_${id}_${locale}`,
				foodId: id,
				alias: alias!,
				pluralAlias: pluralAlias ?? null,
				locale,
				sourceDomain: null,
				defaultForLocale: true,
				defaultMeasureUnitId: null,
				defaultMeasureBaseUnitId: null
			});
		}
		for (const [unitId, weight] of Object.entries(grams)) {
			await database.foodWeights.put({
				...inProduction,
				id: `weight_${id}_${unitId}`,
				foodId: id,
				unitId,
				grams: weight
			});
		}
	}
});

afterAll(async () => {
	database.close();
	await Dexie.delete(database.name);
});

type Choice = { by: 'person' | 'household'; unitId: string };

/** Someone new, who lives where `locale` is used and chose these units. */
const reader = async (
	locale: string,
	choices: readonly Choice[] = [],
	foodChoice?: { foodId: string; unitId: string }
) => {
	const workosUserId = `user_${uuidv7()}`;
	const householdId = `household_${uuidv7()}`;
	const context = { database, authSlotId: 'slot', originDeviceId: uuidv7(), occurredAt: timestamp };
	await signIn(database, context.authSlotId, workosUserId);
	await joinHousehold(database, householdId, workosUserId);
	for (const { by, unitId } of choices) {
		const row = {
			id: uuidv7(),
			baseUnitId: (await database.units.get(unitId))!.baseUnitId,
			locale,
			preferredUnitId: unitId,
			preferredUnitAliasId: null
		};
		if (by === 'person') {
			await upsertTaxonomyRecord(context, 'userUnitDisplayPreference', { ...row, workosUserId });
		} else {
			await upsertTaxonomyRecord(context, 'householdUnitDisplayPreference', {
				...row,
				householdId
			});
		}
	}
	if (foodChoice) {
		await upsertTaxonomyRecord(context, 'userFoodDisplayPreference', {
			id: uuidv7(),
			workosUserId,
			foodId: foodChoice.foodId,
			locale,
			preferredFoodAliasId: null,
			preferredMeasureUnitId: foodChoice.unitId,
			preferredMeasureBaseUnitId: (await database.units.get(foodChoice.unitId))!.baseUnitId
		});
	}
	return loadEffectiveTaxonomyPreferences(database, { workosUserId, householdId, locale });
};

/** Imports one line of a recipe in `language`, and shows it to this person. */
const show = async (
	line: string,
	preferences: Awaited<ReturnType<typeof reader>>,
	{ language = 'en-US', scale = 1 }: { language?: string | null; scale?: number } = {}
) => {
	const catalog = await loadRecipeCatalog(database, 'user_importer');
	const read = createRecipeReader(catalog, { language, lines: [line] }).readLine(line);
	return displayIngredients([read], { preferences, language, scale })[0];
};

describe('amounts in the reader’s units', () => {
	test.each([
		// A food with a weight is weighed, unless it pours.
		['1 cup flour', 'nl-NL', '120 g flour'],
		['1 cup of flour, sifted', 'nl-NL', '120 g of flour, sifted'],
		['1 cup milk', 'nl-NL', '240 ml milk'],
		['1 cup flour', 'en-US', '1 cup flour'],
		['200 g sugar', 'en-US', '1 cup sugar'],
		['250 g flour', 'en-US', '8¾ oz flour'],
		// Without a weight it stays the same kind of unit.
		['1 cup rice', 'nl-NL', '240 ml rice'],
		['8 oz pasta', 'en-GB', '225 g pasta'],
		['1 lb beef', 'nl-NL', '450 g beef'],
		['3 lb beef', 'nl-NL', '1,35 kg beef'],
		['500 g beef', 'en-US', '17½ oz beef'],
		['1 kg beef', 'en-US', '2¼ lb beef'],
		['250 ml stock', 'en-US', '1 cup stock'],
		['100 ml stock', 'en-US', '7 tbsp stock'],
		['15 ml oil', 'en-US', '1 tbsp oil'],
		['2 fl oz oil', 'nl-NL', '60 ml oil'],
		['2 dl cream', 'sv-SE', '2 dl cream'],
		['1 cup cream', 'sv-SE', '2,4 dl cream'],
		['1 cup rice', 'en-AU', '1 cup rice'],
		// Spoons and small amounts read as they are, everywhere.
		['1 tsp salt', 'nl-NL', '1 tl salt'],
		['1 1/2 tbsp oil', 'nl-NL', '1½ el oil'],
		['¼ tsp salt', 'en-US', '¼ tsp salt'],
		['5 g salt', 'en-US', '5 g salt'],
		// Pieces and words the catalog does not know are left alone.
		['3 cloves garlic', 'nl-NL', '3 cloves garlic'],
		['2 large onions', 'nl-NL', '2 large onions'],
		['2 knobs butter', 'nl-NL', '2 knobs butter'],
		['Salt to taste', 'nl-NL', 'Salt to taste'],
		// Both ends of a range convert.
		['2–3 cups flour', 'nl-NL', '240–360 g flour'],
		['1 to 2 lb beef', 'nl-NL', '450–900 g beef'],
		// The recipe's own second amount beats a conversion, and a size is not an amount.
		['1 cup (130 g) flour', 'nl-NL', '130 g flour'],
		['1 cup (130 g) flour', 'en-US', '1 cup (4½ oz) flour'],
		['1 (15-ounce) can beans', 'en-US', '1 (15 oz) can beans'],
		['250g/9oz flour', 'en-US', '9 oz flour'],
		['8 oz (225 g) butter', 'en-US', '8 oz butter'],
		['2 (14 oz) cans tomatoes', 'nl-NL', '2 (400 g) cans tomatoes'],
		['1 cup plus 2 tbsp rice', 'nl-NL', '240 ml plus 2 el rice']
	])('%s for %s reads %s', async (line, locale, shown) => {
		expect(await show(line, await reader(locale))).toBe(shown);
	});

	test.each([
		['1 cup rice', 2, 'en-US', '2 cups rice'],
		['1 tsp salt', 6, 'en-US', '2 tbsp salt'],
		['2 tbsp oil', 4, 'en-US', '½ cup oil'],
		['300 ml stock', 4, 'nl-NL', '1,2 l stock'],
		['123 g beef', 2, 'nl-NL', '246 g beef'],
		['1 onion', 1 / 2, 'nl-NL', '½ onion'],
		['½ cayenne pepper', 1 / 8, 'en-US', '1/16 cayenne pepper'],
		['1 cup rice ($0.50)', 2, 'en-US', '2 cups rice ($1.00)'],
		['2 (14 oz) cans tomatoes', 2, 'en-US', '4 (14 oz) cans tomatoes'],
		['2 cans tomatoes (400 g each)', 2, 'en-GB', '4 tins tomatoes (400 g each)'],
		['2 cans tomatoes (800 g total)', 2, 'en-GB', '4 tins tomatoes (1.6 kg total)'],
		[
			'2 cans tomatoes (400 g each for a total of 800 g)',
			2,
			'en-GB',
			'4 tins tomatoes (400 g each for a total of 1.6 kg)'
		],
		['2 x 400g tins tomatoes', 2, 'en-GB', '4 x 400 g tins tomatoes'],
		['1 cup plus 2 tbsp rice', 2, 'en-US', '2 cups plus ¼ cup rice'],
		['1/2 cup (1 stick) butter', 2, 'en-US', '1 cup (2 sticks) butter'],
		['2 lb thighs (about 8)', 1 / 2, 'en-US', '1 lb thighs (about 4)'],
		['1 (15-ounce) can beans', 2, 'nl-NL', '2 (425 g) can beans'],
		['1 onion, cut in 4', 2, 'nl-NL', '2 onion, cut in 4'],
		['Juice of 2 lemons', 2, 'nl-NL', 'Juice of 4 lemons']
	])('%s times %s for %s reads %s', async (line, scale, locale, shown) => {
		expect(await show(line, await reader(locale), { scale })).toBe(shown);
	});
});

describe('whose units', () => {
	const grams = { unitId: 'grams' };
	const milliliters = { unitId: 'milliliters' };
	const household = { by: 'household' } as const;
	const person = { by: 'person' } as const;

	test.each<[string, string, Choice[], string]>([
		['only grams chosen', '1 cup flour', [{ ...household, ...grams }], '120 g flour'],
		[
			'grams and millilitres chosen',
			'1 cup rice',
			[
				{ ...household, ...grams },
				{ ...household, ...milliliters }
			],
			'240 ml rice'
		],
		[
			'a person who chose cups in a household that chose millilitres',
			'500 ml stock',
			[
				{ ...household, ...milliliters },
				{ ...person, unitId: 'cups' }
			],
			'2 cups stock'
		],
		[
			'cups and teaspoons chosen',
			'1 tsp salt',
			[
				{ ...person, unitId: 'cups' },
				{ ...person, unitId: 'teaspoons' }
			],
			'1 tsp salt'
		],
		['only cups chosen', '1 tsp salt', [{ ...person, unitId: 'cups' }], '1 tsp salt'],
		['only grams chosen', '1500 g beef', [{ ...household, ...grams }], '1500 g beef'],
		// American regional units have no grams, but kilograms still bring them.
		['only kilograms chosen', '500 g beef', [{ ...household, unitId: 'kilograms' }], '500 g beef']
	])('with %s, %s', async (_, line, choices, shown) => {
		expect(await show(line, await reader('en-US', choices))).toBe(shown);
	});

	test('a unit chosen for one food converts between weight, volume and pieces', async () => {
		const inPieces = await reader('nl-NL', [], { foodId: 'onion', unitId: 'each' });
		expect(await show('300 g onions', inPieces)).toBe('2 onions');
		const inGrams = await reader('nl-NL', [], { foodId: 'garlic', unitId: 'grams' });
		expect(await show('3 cloves garlic', inGrams)).toBe('15 g garlic');
		const inSpoons = await reader('nl-NL', [], { foodId: 'sugar', unitId: 'tablespoons' });
		expect(await show('25 g sugar', inSpoons)).toBe('2 el sugar');
	});
});

describe('recipes in their own language', () => {
	test.each([
		['1,5 dl melk', 'nl', '150 ml melk'],
		['1,5 dl melk', null, '150 ml melk'],
		['1.500 g bloem', 'nl-NL', '1500 g bloem'],
		['1.500 kg flour', 'en-US', '1,5 kg flour'],
		['1,500 g flour', 'en-US', '1500 g flour'],
		['1 500 g farine', 'fr-FR', '1500 g farine'],
		['2 à 3 el olie', 'nl-NL', '2–3 el olie'],
		['2 cups bloem', 'nl-NL', '240 g bloem'],
		// A cup, a pint, a tablespoon and a pound are not the same size everywhere.
		['1 cup rice', 'en-AU', '250 ml rice'],
		['1 cup rice', 'en-US', '240 ml rice'],
		['1 cup rice', 'en', '240 ml rice'],
		['1 tasse de riz', 'fr-CA', '250 ml de riz'],
		['2 tbsp oil', 'en-AU', '40 ml oil'],
		['1 pint stock', 'en-GB', '575 ml stock'],
		['1 pint stock', 'en-US', '475 ml stock'],
		['2 pond bieten', 'nl-NL', '1 kg bieten'],
		['3 ons ham', 'nl-NL', '300 g ham'],
		['2 etti di prosciutto', 'it-IT', '200 g di prosciutto'],
		// "Pak" is a package in Dutch, not in English.
		['2 pak choi', 'en-GB', '2 pak choi']
	])('%s in %s reads %s', async (line, language, shown) => {
		expect(await show(line, await reader('nl-NL'), { language })).toBe(shown);
	});

	test.each([
		['1.500 g flour', 'nl-NL', '1.500 g flour'],
		['1.500 g flour', 'en-GB', '1.500 g flour'],
		['6 apples (1 500 g)', 'fr-FR', '12 apples (1 500 g)'],
		['2 400-g cans tomatoes', 'en-GB', '4 400-g cans tomatoes']
	])('%s in no known language is not guessed for %s', async (line, locale, shown) => {
		expect(await show(line, await reader(locale), { language: null, scale: 2 })).toBe(shown);
	});
});

test('a line whose food and unit are not in the catalog shows its own words', async () => {
	const line = {
		originalText: '2 mugs chili crisp',
		sourceUnitLabel: 'mugs',
		sourceFoodLabel: 'chili crisp',
		foodId: uuidv7(),
		quantity: 2,
		quantityMax: null,
		unitId: uuidv7()
	};
	const cups = { ...line, originalText: '2 cups milk', sourceUnitLabel: 'cups', foodId: null };
	const options = { preferences: await reader('nl-NL'), language: 'en-US', scale: 2 };

	expect(
		displayIngredients([line, { ...line, sourceUnitLabel: null }, { ...cups }], options)
	).toEqual(['4 mugs chili crisp', '4 chili crisp', '950 ml chili crisp']);
});

test('shows temperatures in the reader’s unit', async () => {
	const dutch = await reader('nl-NL');
	expect(
		convertInstructionTemperatures(
			'Preheat to 400°F, then cook at 350F. Finish at 375ºF or 300-350°F.',
			dutch
		)
	).toBe('Preheat to 205°C, then cook at 175°C. Finish at 190°C or 150-175°C.');
	expect(convertInstructionTemperatures('Bake at 350°F-375°F. Freeze at -4°F.', dutch)).toBe(
		'Bake at 175°C-190°C. Freeze at -20°C.'
	);
	expect(
		convertInstructionTemperatures('Bake at 200°C. Freezer:-20°C.', await reader('en-US'))
	).toBe('Bake at 390°F. Freezer:-4°F.');
});
