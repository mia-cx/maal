/** Turns the hand-written food and unit names into catalog rows. */
import { CURRENT_SCHEMA_VERSION } from '$lib/domain/contracts/versions.js';

import type { CatalogSource, Food, FoodAlias, FoodWeight, UnitAlias } from '../schema.js';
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
import { unitNames } from './unit-names.js';

/** The catalog fields of a row that ships with the app. */
export const shippedAt = <T extends `${string}Z`, S extends CatalogSource>(
	seededAt: T,
	source: S
) =>
	({
		status: 'in_production',
		source,
		submittedByUserId: null,
		householdId: null,
		correctsId: null,
		schemaVersion: CURRENT_SCHEMA_VERSION,
		revision: 1,
		createdAt: seededAt,
		updatedAt: seededAt,
		deletedAt: null,
		conflictClocks: {}
	}) as const;

const shipped = /* @__PURE__ */ shippedAt('2026-12-25T00:00:00.000Z', 'ai');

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

/** Reads `'Zehe/Zehen | Knoblauchzehe'`. Either apostrophe may be typed; rows always hold `'`. */
const readNames = (names: string) =>
	names
		.replaceAll('’', "'")
		.split('|')
		.map((name) => {
			const [alias = '', pluralAlias = null] = name.split('/').map((form) => form.trim());
			return { alias, pluralAlias };
		});

/** A name's ID comes from what it names and its place in the list, so it survives a correction. */
export const seedAliasId = (
	kind: 'unit' | 'food',
	locale: string,
	namedId: string,
	index: number
): string => `${kind}_alias_seed_${locale.toLowerCase().replaceAll('-', '_')}_${namedId}_${index}`;

export const buildFoods = (baseUnitIdOf: (unitId: string) => string): readonly Food[] =>
	Object.entries(foodSeed).map(([id, [unitId]]) => ({
		...shipped,
		id,
		defaultMeasureUnitId: unitId,
		defaultMeasureBaseUnitId: baseUnitIdOf(unitId),
		mergedIntoId: null
	}));

export const buildFoodAliases = (): readonly FoodAlias[] =>
	Object.entries(namesByLocale()).flatMap(([locale, foods]) =>
		Object.entries(foods).flatMap(([foodId, names]) =>
			readNames(names).map((name, index) => ({
				...shipped,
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
			...shipped,
			source: fdcId === undefined ? ('ai' as const) : ('reference' as const),
			id: `food_weight_seed_${foodId}_${unitId}`,
			foodId,
			unitId,
			grams: grams!
		}))
	);

/** A unit family has one default name per locale: the first name of its base unit. */
export const buildUnitAliases = (baseUnitIdOf: (unitId: string) => string): readonly UnitAlias[] =>
	Object.entries(unitNames()).flatMap(([locale, units]) =>
		Object.entries(units).flatMap(([unitId, names]) =>
			readNames(names).map((name, index) => ({
				...shipped,
				id: seedAliasId('unit', locale, unitId, index),
				unitId,
				baseUnitId: baseUnitIdOf(unitId),
				...name,
				locale,
				sourceDomain: null,
				defaultForLocale: index === 0 && baseUnitIdOf(unitId) === unitId
			}))
		)
	);
