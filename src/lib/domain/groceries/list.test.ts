import { describe, expect, test } from 'vitest';

import { formatMeasure, measureToBuy } from '$lib/taxonomy/measures.js';
import { emptyTaxonomyPreferences } from '$lib/taxonomy/preferences.js';

import {
	groceryMarkId,
	groceryRows,
	pantryView,
	type GroceryListInput,
	type GroceryRow,
	type PlannedMeal
} from './list.js';
import type { GroceryItem, GroceryMark, PantryItem } from './schema.js';

const unit = (baseUnitId: string, toBaseFactor = 1) => ({
	baseUnitId,
	toBaseFactor,
	toBaseOffset: 0
});
const label = (one: string, other = one) => ({ one, other, locale: 'en-GB', chosen: false });
/** Rice weighs 185 g a cup, a potato 170 g. Nothing links a can or a bunch to a weight. */
const preferences = {
	...emptyTaxonomyPreferences('en-GB'),
	units: {
		grams: unit('grams'),
		kilograms: unit('grams', 1000),
		milliliters: unit('milliliters'),
		liters: unit('milliliters', 1000),
		cups: unit('milliliters', 236.588),
		tablespoons: unit('milliliters', 15),
		each: unit('each'),
		pieces: unit('pieces'),
		cloves: unit('cloves'),
		cans: unit('cans')
	},
	unitLabels: {
		grams: label('g'),
		kilograms: label('kg'),
		milliliters: label('ml'),
		liters: label('l'),
		tablespoons: label('tbsp'),
		each: label('each'),
		pieces: label('piece', 'pieces'),
		cloves: label('clove', 'cloves'),
		cans: label('can', 'cans')
	},
	regionalUnits: {
		grams: ['grams', 'kilograms'],
		milliliters: ['milliliters', 'liters', 'tablespoons']
	},
	foods: {
		rice: {
			name: null,
			preferredUnitId: null,
			defaultUnitId: 'grams',
			weights: [{ unitId: 'cups', grams: 185 }]
		},
		potato: {
			name: null,
			preferredUnitId: null,
			defaultUnitId: 'each',
			weights: [{ unitId: 'each', grams: 170 }]
		}
	}
};

const monday = '2026-12-28';
const tuesday = '2026-12-29';
const thursday = '2026-12-31';
const friday = '2027-01-01';
const nextTuesday = '2027-01-05';

let nextId = 0;
const id = () => `01990c69-7f00-7000-8000-${String((nextId += 1)).padStart(12, '0')}`;

type Ingredient = readonly [
	foodId: string | null,
	quantity: number | null,
	unitId?: string | null,
	words?: { label?: string; unitLabel?: string }
];
const meal = (
	title: string,
	date: string,
	ingredients: readonly Ingredient[],
	fields: Partial<PlannedMeal> = {}
): PlannedMeal => ({
	id: id(),
	title,
	date,
	cookedAt: null,
	scale: 1,
	ingredients: ingredients.map(([foodId, quantity, unitId = null, words]) => ({
		foodId,
		label: words?.label ?? foodId ?? '',
		quantity,
		unitId,
		unitLabel: words?.unitLabel ?? null
	})),
	...fields
});

const stored = (updatedAt: string) => ({
	schemaVersion: 1 as const,
	revision: 1,
	createdAt: updatedAt as `${string}Z`,
	updatedAt: updatedAt as `${string}Z`,
	deletedAt: null,
	conflictClocks: {},
	id: id(),
	householdId: 'home'
});
const morning = `${tuesday}T08:00:00.000Z` as const;
const noon = `${tuesday}T12:00:00.000Z` as const;

const mark = (
	{ id: mealId }: PlannedMeal,
	foodId: string | null,
	action: GroceryMark['action'],
	quantity: number | null,
	unitId: string | null = 'grams',
	fields: Partial<GroceryMark> = {}
): GroceryMark => ({
	...stored(morning),
	mealId,
	foodId,
	label: foodId ?? '',
	kind: action === 'bought' ? 'purchase' : 'choice',
	action,
	quantity,
	unitId,
	unitLabel: null,
	...fields
});
const atHome = (foodId: string, fields: Partial<PantryItem> = {}): PantryItem => ({
	...stored(morning),
	foodId,
	status: 'have',
	place: 'pantry',
	quantity: null,
	unitId: null,
	countedAt: null,
	boughtAt: null,
	...fields
});
const added = (labelText: string, fields: Partial<GroceryItem> = {}): GroceryItem => ({
	...stored(morning),
	foodId: null,
	label: labelText,
	quantity: null,
	unitId: null,
	boughtAt: null,
	...fields
});

const input = (fields: Partial<GroceryListInput>): GroceryListInput => ({
	today: tuesday,
	range: { start: tuesday, end: '2027-01-03' },
	meals: [],
	marks: [],
	droppedMeals: new Map(),
	items: [],
	pantry: [],
	measures: preferences,
	mergedFoods: {},
	dateOf: (instant) => instant.slice(0, 10),
	...fields
});
const amountsIn = (amounts: GroceryRow['amounts'], foodId: string | null) =>
	amounts
		.map((amount) =>
			amount.unitLabel === null
				? formatMeasure(
						measureToBuy({ ...amount, quantityMax: null }, preferences, foodId),
						preferences
					)
				: `${amount.quantity} ${amount.unitLabel}`
		)
		.join(' + ');
/** Each row as someone reads it: "list rice 900 g". */
const read = (fields: Partial<GroceryListInput>): string[] =>
	groceryRows(input(fields))
		.map(({ status, foodId, label: words, amounts, atHome: home, isSpare }) =>
			[
				status,
				foodId ?? words,
				amountsIn(amounts, foodId),
				home.length > 0 && `(${amountsIn(home, foodId)} at home)`,
				isSpare && 'without a meal'
			]
				.filter(Boolean)
				.join(' ')
		)
		.toSorted();

describe('adding up', () => {
	const cases: readonly [name: string, meals: PlannedMeal[], expected: string[]][] = [
		[
			'the same food in one family of units',
			[
				meal('A', tuesday, [['rice', 400, 'grams']]),
				meal('B', friday, [['rice', 0.85, 'kilograms']])
			],
			['list rice 1.25 kg']
		],
		[
			'units that a food weight links',
			[meal('A', tuesday, [['rice', 400, 'grams']]), meal('B', friday, [['rice', 1, 'cups']])],
			['list rice 590 g']
		],
		[
			'nothing links a can to a weight, so both amounts stay',
			[meal('A', tuesday, [['beans', 2, 'cans']]), meal('B', friday, [['beans', 300, 'grams']])],
			['list beans 300 g + 2 cans']
		],
		[
			'"1 onion" and "1 piece onion" are the same',
			[meal('A', tuesday, [['onion', 1]]), meal('B', friday, [['onion', 1, 'pieces']])],
			['list onion 2']
		],
		[
			'rounds up once, at the end',
			[
				meal('A', tuesday, [['garlic', 4.5, 'cloves']]),
				meal('B', friday, [['garlic', 4, 'cloves']], { scale: 0.5 })
			],
			['list garlic 7 cloves']
		],
		[
			'words the catalog does not know keep their amount and unit',
			[
				meal('A', tuesday, [[null, 2, null, { label: 'Ramsons', unitLabel: 'handfuls' }]]),
				meal('B', friday, [[null, 1, 'grams', { label: 'dragon dust' }]])
			],
			['list Ramsons 2 handfuls', 'list dragon dust 1 g']
		],
		[
			'cooked meals, days before today and days outside the range add nothing',
			[
				meal('A', tuesday, [['rice', 400, 'grams']], { cookedAt: noon }),
				meal('B', monday, [['rice', 400, 'grams']]),
				meal('C', nextTuesday, [['rice', 400, 'grams']])
			],
			[]
		],
		[
			'tap water is not for sale',
			[meal('A', tuesday, [[null, 1, 'liters', { label: 'Water, boiling' }]])],
			['home Water, boiling 1 l']
		]
	];
	test.each(cases)('%s', (_name, meals, expected) => {
		expect(read({ meals })).toEqual(expected);
	});

	test('a merged food counts as the one that is left, ticks included', () => {
		const chilli = meal('Chilli', tuesday, [['basmati', 400, 'grams']]);
		const curry = meal('Curry', friday, [['rice', 100, 'grams']]);
		expect(
			read({
				meals: [chilli, curry],
				marks: [mark(chilli, 'basmati', 'bought', 400)],
				mergedFoods: { basmati: 'rice' }
			})
		).toEqual(['list rice 100 g']);
	});
});

describe('a plan that changes after shopping', () => {
	const chilli = meal('Chilli', tuesday, [['mince', 750, 'grams']]);
	const bought = [mark(chilli, 'mince', 'bought', 750)];

	test('shopping done, nothing is left', () => {
		expect(read({ meals: [chilli], marks: bought })).toEqual(['bought mince 750 g']);
	});
	test('more guests only add what is missing', () => {
		expect(read({ meals: [{ ...chilli, scale: 4 / 3 }], marks: bought })).toEqual([
			'list mince 250 g'
		]);
	});
	test('fewer guests leave it bought, with the amount', () => {
		expect(read({ meals: [{ ...chilli, scale: 0.5 }], marks: bought })).toEqual([
			'bought mince 750 g'
		]);
	});
	test('a meal that moves takes what was bought along', () => {
		const moved = { ...chilli, date: nextTuesday };
		expect(read({ meals: [moved], marks: bought })).toEqual([]);
		expect(
			read({ meals: [moved], marks: bought, range: { start: nextTuesday, end: nextTuesday } })
		).toEqual(['bought mince 750 g']);
	});
	test('food for a dropped meal stays in sight, and pays for no other meal', () => {
		const pasta = meal('Pasta', friday, [['mince', 300, 'grams']]);
		expect(
			read({ meals: [pasta], marks: bought, droppedMeals: new Map([[chilli.id, null]]) })
		).toEqual(['bought mince 750 g without a meal', 'list mince 300 g']);
	});
	test('a tick on words still counts once the food behind them is known', () => {
		const words = { label: 'Minced beef' };
		const linked = meal('Chilli', tuesday, [['mince', 750, 'grams', words]]);
		const tick = mark(linked, null, 'bought', 750, 'grams', { label: 'minced beef' });
		expect(read({ meals: [linked], marks: [tick] })).toEqual(['bought mince 750 g']);
	});
});

describe('what is at home', () => {
	const pilaf = meal('Pilaf', tuesday, [['rice', 400, 'grams']]);
	const curry = meal('Curry', friday, [['rice', 500, 'grams']]);
	const meals = [pilaf, curry];
	const counted = (quantity: number, fields: Partial<PantryItem> = {}) =>
		atHome('rice', { quantity, unitId: 'grams', countedAt: morning, ...fields });

	test('asks once, for every day that needs it', () => {
		const [row] = groceryRows(input({ meals, pantry: [atHome('rice')] }));
		expect(row).toMatchObject({
			status: 'question',
			meals: [{ title: 'Pilaf' }, { title: 'Curry' }]
		});
		expect(amountsIn(row!.amounts, 'rice')).toBe('900 g');
	});

	test('names every meal that uses the food, also one that needs nothing bought', () => {
		const [row] = groceryRows(input({ meals, pantry: [counted(450)] }));
		expect(row?.meals.map(({ title }) => title)).toEqual(['Pilaf', 'Curry']);
	});

	const cases: readonly [name: string, fields: Partial<GroceryListInput>, expected: string[]][] = [
		['no question when no day needs the food', { pantry: [atHome('rice')] }, []],
		[
			'no question about a known amount: the rest goes on the list',
			{ meals, pantry: [counted(300)] },
			['list rice 600 g (300 g at home)']
		],
		[
			'enough at home stays off the list, in sight',
			{ meals, pantry: [counted(1000)] },
			['home rice 900 g']
		],
		[
			'"yes" is not asked again',
			{
				meals,
				pantry: [atHome('rice')],
				marks: [mark(pilaf, 'rice', 'home', 400), mark(curry, 'rice', 'home', 500)]
			},
			['home rice 900 g']
		],
		[
			'more guests after "yes" ask again, for all of it',
			{
				meals: [{ ...pilaf, scale: 2 }, curry],
				pantry: [atHome('rice')],
				marks: [mark(pilaf, 'rice', 'home', 400), mark(curry, 'rice', 'home', 500)]
			},
			['question rice 1.3 kg']
		],
		[
			'"add to list" holds for the other days too',
			{ meals, pantry: [atHome('rice')], marks: [mark(pilaf, 'rice', 'list', null)] },
			['list rice 900 g']
		],
		[
			'out after "yes" puts it back on the list',
			{
				meals: [pilaf],
				pantry: [atHome('rice', { status: 'out', updatedAt: noon })],
				marks: [mark(pilaf, 'rice', 'home', 400)]
			},
			['list rice 400 g']
		],
		[
			'running low goes on the list without a meal',
			{ pantry: [atHome('oil', { status: 'low' })] },
			['list oil']
		],
		[
			'salt to taste is no question',
			{ meals: [meal('Soup', tuesday, [['salt', null]])], pantry: [atHome('salt')] },
			['home salt']
		],
		[
			'a meal before the chosen days uses the food first',
			{ meals, pantry: [counted(500)], range: { start: friday, end: friday } },
			['list rice 400 g (100 g at home)']
		],
		[
			'a meal cooked since the amount was noted used some',
			{ meals: [{ ...pilaf, cookedAt: noon }, curry], pantry: [counted(600)] },
			['list rice 300 g (200 g at home)']
		],
		[
			'an amount in a unit that nothing links is a question',
			{ meals: [pilaf], pantry: [counted(2, { unitId: 'cans' })] },
			['question rice 400 g']
		],
		[
			'an amount noted months ago is a question',
			{ meals: [pilaf], pantry: [counted(1000, { countedAt: '2026-09-01T08:00:00.000Z' })] },
			['question rice 400 g']
		]
	];
	test.each(cases)('%s', (_name, fields, expected) => {
		expect(read(fields)).toEqual(expected);
	});

	test('what is left of a pack goes down by what later meals did not buy', () => {
		const left = (planned: PlannedMeal[], marks: GroceryMark[] = []) =>
			pantryView(
				input({ meals: planned, marks, pantry: [counted(0.6, { unitId: 'kilograms' })] })
			).map(({ quantity }) => quantity && Number(quantity.toFixed(3)));
		const cooked = { ...pilaf, cookedAt: noon };
		expect(left([cooked])).toEqual([0.2]);
		expect(left([cooked], [mark(cooked, 'rice', 'bought', 400)])).toEqual([0.6]);
		// A used-up food is no longer at home.
		expect(left([cooked, { ...curry, date: tuesday, cookedAt: noon }])).toEqual([]);
	});
});

describe('what people add', () => {
	test('stays until bought, and for the rest of that day', () => {
		expect(read({ items: [added('Kitchen paper')] })).toEqual(['list Kitchen paper']);
		expect(read({ items: [added('Kitchen paper', { boughtAt: noon })] })).toEqual([
			'bought Kitchen paper'
		]);
		expect(
			read({ items: [added('Kitchen paper', { boughtAt: `${monday}T12:00:00.000Z` })] })
		).toEqual([]);
	});
	test('adds up with the same food from the plan', () => {
		expect(
			read({
				meals: [meal('Soup', thursday, [['potato', 3]])],
				items: [added('potatoes', { foodId: 'potato', quantity: 1, unitId: 'kilograms' })]
			})
		).toEqual(['list potato 1.51 kg']);
	});
});

test('two devices give the same tick the same ID, and a tick and an answer different ones', () => {
	const chilli = meal('Chilli', tuesday, []);
	const tick = mark(chilli, 'onion', 'bought', 3, 'each');
	expect(groceryMarkId('home', { ...tick, quantity: 5 })).toBe(groceryMarkId('home', tick));
	expect(groceryMarkId('home', { ...tick, kind: 'choice' })).not.toBe(groceryMarkId('home', tick));
	expect(groceryMarkId('other', tick)).not.toBe(groceryMarkId('home', tick));
});
