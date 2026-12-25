import 'fake-indexeddb/auto';

import Dexie from 'dexie';
import { uuidv7 } from 'uuidv7';
import { afterEach, describe, expect, test } from 'vitest';

import { openMaalDatabase, type MaalDatabase } from '$lib/client/local/database.js';
import {
	createRecipeFromEditor,
	updateRecipeFromEditor,
	type RecipeEditorPatch
} from '$lib/client/recipes/index.js';
import { reconcileRecipeLines } from '$lib/client/recipes/commands.js';
import {
	importedCandidateToMenuItem,
	mergeEditorIntoImportedCandidate
} from '$lib/menu/recipe-local-adapter.js';
import { SHIPPED_CATALOG } from '$lib/recipes/source-normalization.js';
import { parseRecipeCandidate } from '$lib/server/recipe-import/parser.js';

const now = '2026-08-22T08:00:00.000Z';

const databases: MaalDatabase[] = [];
afterEach(async () => {
	for (const database of databases) {
		database.close();
		await Dexie.delete(database.name);
	}
	databases.length = 0;
});

const importRecipe = (
	ingredients: string[],
	instructions: string[],
	{ page = '', inLanguage }: { page?: string; inLanguage?: unknown } = {}
) =>
	parseRecipeCandidate({
		html: `${page}<script type="application/ld+json">${JSON.stringify({
			'@type': 'Recipe',
			name: 'Bread',
			inLanguage,
			recipeIngredient: ingredients,
			recipeInstructions: instructions
		})}</script>`,
		finalUrl: 'https://example.com/bread',
		now
	});

const editorPatch = (
	ingredients: RecipeEditorPatch['ingredients'],
	instructions: RecipeEditorPatch['instructions']
): RecipeEditorPatch => ({
	title: 'Bread',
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
	ingredients,
	instructions
});

const context = {
	authSlotId: 'slot-alice',
	ownerUserId: 'user_alice',
	originDeviceId: uuidv7(),
	occurredAt: now
} as const;

const fahrenheitEvent = {
	kind: 'temperature',
	appliance: null,
	sourceText: '350°F',
	value: 350,
	unitId: 'fahrenheit',
	baseUnitId: 'celsius'
};

describe('URL import', () => {
	test('splits ingredient lines and resolves seed units, keeping the source line', async () => {
		const candidate = await importRecipe(
			['1 1/2 cups flour', '½ tsp salt', '2 large eggs', '1 T sugar'],
			['Mix.']
		);
		expect(candidate.ingredients).toEqual([
			expect.objectContaining({
				originalText: '1 1/2 cups flour',
				sourceAmountText: '1 1/2',
				quantity: 1.5,
				quantityMax: null,
				sourceUnitLabel: 'cups',
				sourceFoodLabel: 'flour',
				foodId: 'flour',
				unitId: 'cups',
				baseUnitId: 'milliliters'
			}),
			expect.objectContaining({
				sourceAmountText: '½',
				quantity: 0.5,
				sourceUnitLabel: 'tsp',
				sourceFoodLabel: 'salt',
				unitId: 'teaspoons',
				baseUnitId: 'milliliters'
			}),
			expect.objectContaining({
				originalText: '2 large eggs',
				sourceAmountText: '2',
				quantity: 2,
				sourceUnitLabel: null,
				sourceFoodLabel: 'large eggs',
				unitId: null,
				baseUnitId: null
			}),
			// "T" (tablespoon) and "t" (teaspoon) collide case-insensitively, so neither is guessed.
			expect.objectContaining({ quantity: 1, sourceUnitLabel: null, unitId: null })
		]);
	});

	test('the editor shows an imported line in the recipe’s own words', async () => {
		const candidate = await importRecipe(['1,5 dl melk', '2 el. olijfolie'], ['Mix.'], {
			inLanguage: 'nl'
		});
		expect(importedCandidateToMenuItem(candidate, uuidv7()).ingredients).toMatchObject([
			{ amount: '1,5', unit: 'dl', item: 'melk' },
			{ amount: '2', unit: 'el.', item: 'olijfolie' }
		]);
		expect(candidate.ingredients).toMatchObject([
			{ originalText: '1,5 dl melk', quantity: 1.5, unitId: 'deciliters' },
			{ originalText: '2 el. olijfolie', quantity: 2, unitId: 'tablespoons' }
		]);
	});

	test.each([
		['the recipe data', { inLanguage: 'nl_NL' }, 'nl-NL', 1500],
		['its language object', { inLanguage: { name: 'Dutch', alternateName: 'nl' } }, 'nl', 1500],
		['the page', { page: '<html class="x" lang="nl-NL">' }, 'nl-NL', 1500],
		['an English page', { page: '<html lang="en-US">' }, 'en-US', 1.5],
		// Nothing says whether this is 1500 g or 1.5 g, so it is left unread.
		['nothing', {}, null, null]
	])('reads "1.500 g" in the language of %s', async (_, source, sourceLanguage, quantity) => {
		const candidate = await importRecipe(['1.500 g bloem'], ['Mix.'], source);
		expect(candidate).toMatchObject({ sourceLanguage, ingredients: [{ quantity }] });
	});

	test('derives temperature events from instruction text', async () => {
		const candidate = await importRecipe(['flour'], ['Preheat to 350°F.', 'Bake at 200°C.']);
		const [preheat, bake] = candidate.instructions;
		expect(candidate.instructionEvents).toEqual([
			expect.objectContaining({ ...fahrenheitEvent, recipeInstructionId: preheat?.id }),
			expect.objectContaining({
				recipeInstructionId: bake?.id,
				kind: 'temperature',
				sourceText: '200°C',
				value: 200,
				unitId: 'celsius',
				baseValue: 200,
				baseUnitId: 'celsius'
			})
		]);
		expect(candidate.instructionEvents[0]?.baseValue).toBeCloseTo(176.67, 2);
	});

	// "1-1/2" may mean one and a half, so an amount that does not go up is left unread.
	const amounts = [
		['½-1', 0.5, 1],
		['2–3', 2, 3],
		['½—1', 0.5, 1],
		['1 1/2 to 2', 1.5, 2],
		['1-1/2', null, null],
		['1/0', null, null]
	] as const;

	test.each(amounts)('imports the amount %s as %s to %s', async (amount, from, to) => {
		const candidate = await importRecipe([`${amount} tsp salt`], ['Mix.']);
		expect(candidate.ingredients[0]).toMatchObject({
			originalText: `${amount} tsp salt`,
			sourceAmountText: amount,
			quantity: from,
			quantityMax: to,
			sourceUnitLabel: 'tsp',
			sourceFoodLabel: 'salt'
		});
	});

	test.each(amounts)('an editor save keeps the amount %s as %s to %s', async (amount, from, to) => {
		const database = await openMaalDatabase(`recipe-normalization-${crypto.randomUUID()}`);
		databases.push(database);
		const created = await createRecipeFromEditor(
			database,
			context,
			editorPatch(
				[{ id: null, amount, unit: 'tsp', item: 'salt' }],
				[{ id: null, position: 1, text: 'Mix.' }]
			)
		);
		expect(created.ingredients[0]).toMatchObject({
			sourceAmountText: amount,
			quantity: from,
			quantityMax: to,
			sourceFoodLabel: 'salt'
		});
	});

	test('decodes degree entities in imported instruction text', async () => {
		const candidate = await importRecipe(
			['flour'],
			['Preheat to 350&deg;F.', 'Then bake at 200&#176;C or 180&#xB0;C.']
		);
		expect(candidate.instructionEvents).toEqual([
			expect.objectContaining({ sourceText: '350°F', value: 350, unitId: 'fahrenheit' }),
			expect.objectContaining({ sourceText: '200°C', value: 200, unitId: 'celsius' }),
			expect.objectContaining({ sourceText: '180°C', value: 180, unitId: 'celsius' })
		]);
	});

	test.each(['1½', '1 ½'])('parses the Unicode mixed fraction %s', async (amount) => {
		const candidate = await importRecipe([`${amount} cups flour`, '2 ¾  teaspoons salt'], ['Mix.']);
		expect(candidate.ingredients).toEqual([
			expect.objectContaining({
				sourceAmountText: amount,
				quantity: 1.5,
				sourceUnitLabel: 'cups',
				sourceFoodLabel: 'flour',
				unitId: 'cups'
			}),
			expect.objectContaining({
				quantity: 2.75,
				sourceUnitLabel: 'teaspoons',
				sourceFoodLabel: 'salt',
				unitId: 'teaspoons'
			})
		]);
	});

	test('resolves multi-word unit aliases by longest match', async () => {
		const candidate = await importRecipe(
			['8 fl oz milk', '1 fluid ounce cream', '16 fluid ounces broth'],
			['Mix.']
		);
		expect(candidate.ingredients).toEqual([
			expect.objectContaining({
				sourceAmountText: '8',
				quantity: 8,
				sourceUnitLabel: 'fl oz',
				sourceFoodLabel: 'milk',
				unitId: 'fluid_ounces',
				baseUnitId: 'milliliters'
			}),
			expect.objectContaining({
				quantity: 1,
				sourceUnitLabel: 'fluid ounce',
				sourceFoodLabel: 'cream',
				unitId: 'fluid_ounces'
			}),
			expect.objectContaining({
				quantity: 16,
				sourceUnitLabel: 'fluid ounces',
				sourceFoodLabel: 'broth',
				unitId: 'fluid_ounces'
			})
		]);
	});

	test('an amount-only edit keeps the resolved food link', () => {
		const ingredient = {
			id: uuidv7(),
			lineIndex: 0,
			originalText: '800 g tomatoes',
			sourceAmountText: '800',
			sourceUnitLabel: 'g',
			sourceFoodLabel: 'tomatoes',
			foodId: 'food_tomato',
			quantity: 800,
			quantityMax: null,
			unitId: 'grams',
			baseUnitId: 'grams',
			optional: false,
			confidence: 1,
			createdAt: now
		};
		const lines = reconcileRecipeLines(
			{
				ingredients: [ingredient],
				instructions: [],
				instructionEvents: [],
				sourceLanguage: null
			},
			{
				ingredients: [{ id: ingredient.id, amount: '400', unit: 'g', item: 'tomatoes' }],
				instructions: []
			},
			now as `${string}Z`,
			SHIPPED_CATALOG
		);
		expect(lines.ingredients[0]).toMatchObject({
			quantity: 400,
			foodId: 'food_tomato'
		});
	});

	test('review edits re-derive changed lines and keep untouched ones', async () => {
		const candidate = await importRecipe(['1 cup flour'], ['Preheat to 350°F.', 'Mix.']);
		const draft = importedCandidateToMenuItem(candidate, uuidv7());
		const merged = mergeEditorIntoImportedCandidate(
			candidate,
			{
				...draft,
				ingredients: draft.ingredients?.map((row) => ({ ...row, amount: '2 1/2' })),
				instructions: draft.instructions?.map((row) =>
					row.position === 1 ? { ...row, text: 'Preheat to 200°C.' } : row
				)
			},
			SHIPPED_CATALOG
		);
		expect(merged.ingredients[0]).toMatchObject({
			sourceAmountText: '2 1/2',
			quantity: 2.5,
			unitId: 'cups'
		});
		expect(merged.instructionEvents).toEqual([
			expect.objectContaining({
				recipeInstructionId: candidate.instructions[0]?.id,
				sourceText: '200°C',
				unitId: 'celsius'
			})
		]);
	});
});

describe('editor save', () => {
	test('a recipe saved while the foods are still installing finds its food', async () => {
		const database = await openMaalDatabase(`recipe-normalization-${crypto.randomUUID()}`, {
			waitForCatalog: false
		});
		databases.push(database);
		const created = await createRecipeFromEditor(
			database,
			context,
			editorPatch(
				[{ id: null, amount: '2', unit: 'cups', item: 'flour' }],
				[{ id: null, position: 1, text: 'Mix.' }]
			)
		);
		expect(created.ingredients[0]).toMatchObject({ foodId: 'flour', unitId: 'cups' });
	});

	test('parses amounts and temperatures on create, and regenerates events when text changes', async () => {
		const database = await openMaalDatabase(`recipe-normalization-${crypto.randomUUID()}`);
		databases.push(database);
		const created = await createRecipeFromEditor(
			database,
			context,
			editorPatch(
				[{ id: null, amount: '1 1/2', unit: 'cups', item: 'flour' }],
				[{ id: null, position: 1, text: 'Preheat to 350°F.' }]
			)
		);
		expect(created.ingredients[0]).toMatchObject({
			originalText: '1 1/2 cups flour',
			sourceAmountText: '1 1/2',
			quantity: 1.5,
			sourceUnitLabel: 'cups',
			sourceFoodLabel: 'flour',
			unitId: 'cups',
			baseUnitId: 'milliliters'
		});
		expect(created.instructionEvents).toEqual([expect.objectContaining(fahrenheitEvent)]);

		const instruction = created.instructions[0]!;
		const updated = await updateRecipeFromEditor(
			database,
			{ ...context, occurredAt: '2026-08-23T08:00:00.000Z' },
			created.id,
			editorPatch(
				[{ id: created.ingredients[0]!.id, amount: '¾', unit: 'cups', item: 'flour' }],
				[{ id: instruction.id, position: 1, text: 'Preheat to 200°C.' }]
			)
		);
		expect(updated.ingredients[0]).toMatchObject({ quantity: 0.75 });
		expect(updated.instructionEvents).toEqual([
			expect.objectContaining({
				recipeInstructionId: instruction.id,
				sourceText: '200°C',
				value: 200,
				unitId: 'celsius'
			})
		]);
	});
});
