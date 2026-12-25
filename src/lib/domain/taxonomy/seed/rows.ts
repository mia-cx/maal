/** Turns the hand-written foods and their names into catalog rows. */
import type { Food, FoodAlias, FoodWeight } from '../schema.js';
import { da } from './foods.da.js';
import { de, regionalDe } from './foods.de.js';
import { en, regionalEn } from './foods.en.js';
import { es, regionalEs } from './foods.es.js';
import { fr, regionalFr } from './foods.fr.js';
import { it } from './foods.it.js';
import { nl, regionalNl } from './foods.nl.js';
import { no } from './foods.no.js';
import { pt, regionalPt } from './foods.pt.js';
import { sv } from './foods.sv.js';
import { foodSeed } from './foods.js';
import { readNames, seedAliasId, starter } from './shipped.js';
import { baseUnitIdOf } from './units.js';

const namesByLocale = () => ({
	en,
	nl,
	de,
	sv,
	da,
	no,
	es,
	fr,
	it,
	pt,
	...regionalEn,
	...regionalNl,
	...regionalDe,
	...regionalEs,
	...regionalFr,
	...regionalPt
});

export const buildFoods = (): readonly Food[] =>
	Object.entries(foodSeed).map(([id, [unitId]]) => ({
		...starter,
		id,
		defaultMeasureUnitId: unitId,
		defaultMeasureBaseUnitId: baseUnitIdOf(unitId),
		mergedIntoId: null
	}));

export const buildFoodAliases = (): readonly FoodAlias[] =>
	Object.entries(namesByLocale()).flatMap(([locale, foods]) =>
		Object.entries(foods).flatMap(([foodId, names]) =>
			readNames(names).map((name, index) => ({
				...starter,
				id: seedAliasId('food', locale, foodId, index),
				foodId,
				...name,
				locale,
				sourceDomain: null,
				defaultForLocale: index === 0,
				defaultMeasureUnitId: null,
				defaultMeasureBaseUnitId: null
			}))
		)
	);

export const buildFoodWeights = (): readonly FoodWeight[] =>
	Object.entries(foodSeed).flatMap(([foodId, [, weights = {}]]) =>
		Object.entries(weights).map(([unitId, [grams, fdcId]]: [string, readonly number[]]) => ({
			...starter,
			source: fdcId === undefined ? ('ai' as const) : ('reference' as const),
			id: `food_weight_seed_${foodId}_${unitId}`,
			foodId,
			unitId,
			grams: grams!
		}))
	);
