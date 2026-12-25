/**
 * Checks the hand-written seed. The generator and CI run this, and devices trust what they are sent.
 * It is not part of `global-seed.ts`, because the schemas would keep that in the first download.
 */
import { Schema } from 'effect';

import {
	GLOBAL_FOOD_ALIAS_SEED,
	GLOBAL_FOOD_SEED,
	GLOBAL_FOOD_WEIGHT_SEED,
	GLOBAL_UNIT_ALIAS_SEED,
	GLOBAL_UNIT_SEED
} from '../global-seed.js';
import {
	FoodAliasSchema,
	FoodSchema,
	FoodWeightSchema,
	UnitAliasSchema,
	UnitSchema
} from '../schema.js';

const languages = ['en', 'nl', 'de', 'sv', 'da', 'no', 'es', 'fr', 'it', 'pt'];

interface Name {
	/** The food or unit it names. */
	readonly namedId: string;
	readonly alias: string;
	readonly pluralAlias: string | null;
	readonly locale: string;
	readonly defaultForLocale: boolean;
}

const requireUnique = (keys: readonly string[], what: string): void => {
	const seen = new Set<string>();
	for (const key of keys) {
		if (seen.has(key)) throw new TypeError(`${what}: ${key} appears twice.`);
		seen.add(key);
	}
};

const requireNames = (ids: readonly string[], names: readonly Name[]): void => {
	const named = new Set(names.map(({ namedId, locale }) => `${namedId} ${locale.split('-')[0]}`));
	for (const id of ids) {
		const missing = languages.find((language) => !named.has(`${id} ${language}`));
		if (missing) throw new TypeError(`${id} has no name in ${missing}.`);
	}
};

/** A name that means two things in one locale is never matched, and a repeat adds nothing. */
const requireDistinctNames = (names: readonly Name[]): void => {
	const meanings = new Map<string, string>();
	for (const { namedId, alias, pluralAlias, locale } of names) {
		for (const name of new Set([alias, pluralAlias ?? alias])) {
			if (name === '' || name.includes('/')) throw new TypeError(`${namedId} has a broken name.`);
			const key = `${locale} "${name.toLowerCase()}"`;
			const other = meanings.get(key);
			if (other !== undefined) throw new TypeError(`${key} names ${other}, then ${namedId}.`);
			meanings.set(key, namedId);
		}
	}
};

export const validateGlobalTaxonomySeed = (): void => {
	const foods = Schema.decodeUnknownSync(Schema.Array(FoodSchema))(GLOBAL_FOOD_SEED);
	const units = Schema.decodeUnknownSync(Schema.Array(UnitSchema))(GLOBAL_UNIT_SEED);
	const weights = Schema.decodeUnknownSync(Schema.Array(FoodWeightSchema))(GLOBAL_FOOD_WEIGHT_SEED);
	const foodNames = Schema.decodeUnknownSync(Schema.Array(FoodAliasSchema))(
		GLOBAL_FOOD_ALIAS_SEED
	).map((row) => ({ ...row, namedId: row.foodId }));
	const unitNames = Schema.decodeUnknownSync(Schema.Array(UnitAliasSchema))(
		GLOBAL_UNIT_ALIAS_SEED
	).map((row) => ({ ...row, namedId: row.unitId }));

	for (const rows of [foods, units, weights, foodNames, unitNames]) {
		requireUnique(
			rows.map(({ id }) => id),
			'Seed ID'
		);
	}
	requireUnique(
		weights.map(({ foodId, unitId }) => `${foodId} in ${unitId}`),
		'Food weight'
	);
	requireUnique(
		foodNames.filter((row) => row.defaultForLocale).map((row) => `${row.foodId} ${row.locale}`),
		'Default food name'
	);
	requireUnique(
		unitNames.filter((row) => row.defaultForLocale).map((row) => `${row.baseUnitId} ${row.locale}`),
		'Default unit name'
	);

	const baseUnitIds = new Map(units.map(({ id, baseUnitId }) => [id, baseUnitId]));
	const requireUnitPair = (unitId: string | null, baseUnitId: string | null, id: string): void => {
		if (unitId !== null && baseUnitIds.get(unitId) !== baseUnitId) {
			throw new TypeError(`${id} uses a unit and a base unit that do not belong together.`);
		}
	};
	for (const { id, baseUnitId } of units) requireUnitPair(baseUnitId, baseUnitId, id);
	for (const row of unitNames) requireUnitPair(row.unitId, row.baseUnitId, row.id);
	for (const row of [...foods, ...foodNames]) {
		requireUnitPair(row.defaultMeasureUnitId, row.defaultMeasureBaseUnitId, row.id);
	}
	const foodIds = new Set(foods.map(({ id }) => id));
	for (const { id, foodId, unitId } of weights) {
		if (!foodIds.has(foodId) || !baseUnitIds.has(unitId)) {
			throw new TypeError(`${id} needs a food and a unit from the seed.`);
		}
	}

	requireNames([...foodIds], foodNames);
	requireNames([...baseUnitIds.keys()], unitNames);
	requireDistinctNames(foodNames);
	// The first unit names came with clashes ("t" and "T"), and those rows have shipped.
	requireDistinctNames(unitNames.filter(({ source }) => source !== 'reference'));
};
