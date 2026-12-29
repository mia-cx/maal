import { showsInHousehold } from '$lib/client/local/catalog-usage.js';
import type { MaalDatabase } from '$lib/client/local/database.js';
import {
	DURATION_FAMILY,
	TEMPERATURE_FAMILY,
	VOLUME_FAMILY,
	WEIGHT_FAMILY
} from '$lib/domain/taxonomy/regional-units.js';
import { isShippedId, type FoodAlias, type UnitAlias } from '$lib/domain/taxonomy/schema.js';
import { byScopeAndLocale, localeRank } from '$lib/taxonomy/aliases.js';

import { readFoodAliases, readUnitAliases } from './alias-names.js';
import { loadEffectiveTaxonomyPreferences } from './effective-preferences.js';
import { usableRows } from './usable-catalog.js';

export interface TaxonomyOption {
	value: string;
	label: string;
	keywords?: readonly string[];
	/** The base unit or food that this name belongs to. */
	of?: string;
}

export interface UnitOptions {
	weightPresetOptions: readonly TaxonomyOption[];
	volumePresetOptions: readonly TaxonomyOption[];
	temperaturePresetOptions: readonly TaxonomyOption[];
	baseUnitOptions: readonly TaxonomyOption[];
	unitAliasOptions: readonly TaxonomyOption[];
	measureUnitOptions: readonly TaxonomyOption[];
	/** Units an ingredient can use, so no temperatures or durations. */
	ingredientUnitOptions: readonly TaxonomyOption[];
	/** The volumes and weights this person uses, to say how much a new unit is. */
	sizeUnitOptions: readonly TaxonomyOption[];
}

export interface FoodOptions {
	foodOptions: readonly TaxonomyOption[];
	foodAliasOptions: readonly TaxonomyOption[];
}

type Ranks = ReturnType<typeof localeRank>;

const bestByKey = <T extends { locale: string; scopeRank: number }, K>(
	rows: readonly T[],
	key: (row: T) => K,
	ranks: Ranks
): Map<K, T> => {
	const result = new Map<K, T>();
	for (const row of [...rows].sort(byScopeAndLocale(ranks))) {
		const rowKey = key(row);
		if (!result.has(rowKey)) result.set(rowKey, row);
	}
	return result;
};

/**
 * Keeps the catalog rows someone in this household can pick. Look a row up by ID instead when a meal
 * uses it: its submitter may have left. The catalog has thousands of food names, so read only the
 * rows you need.
 */
export const usableInHousehold = async (
	database: MaalDatabase,
	params: { workosUserId: string; householdId: string }
): Promise<ReturnType<typeof usableRows>> =>
	usableRows(
		params.workosUserId,
		await database.memberships.where('householdId').equals(params.householdId).toArray()
	);

const labelFromId = (id: string): string => id.replaceAll('_', ' ');

const wordsOfId = (id: string): string[] => (isShippedId(id) ? [labelFromId(id)] : []);

/** Weight, volume, and temperature have their own setting, so they are not unit overrides too. */
export const PRESET_BASE_UNIT_IDS: ReadonlySet<string> = new Set([
	WEIGHT_FAMILY,
	VOLUME_FAMILY,
	TEMPERATURE_FAMILY
]);

type HouseholdReader = { workosUserId: string; householdId: string; locale: string };

/** A saved name must be in a language this household reads, so names in others are no choice. */
const isOffered =
	(ranks: Ranks) =>
	(row: { sourceDomain: string | null; locale: string }): boolean =>
		row.sourceDomain === null && ranks.has(row.locale);

/**
 * The names of each food or unit: the one to show, and all to search by. A housemate can add one in
 * another language, and any name says more than an ID.
 */
const namesOf = <T extends UnitAlias | FoodAlias>(
	aliases: readonly T[],
	idOf: (row: T) => string,
	ranks: Ranks
) => {
	const names = aliases
		// Shipped names come in every language, so the ones nobody here reads would only cost time.
		.filter(
			(row) => row.sourceDomain === null && (ranks.has(row.locale) || row.status === 'in_review')
		)
		.map((row) => ({
			id: idOf(row),
			alias: row.alias,
			pluralAlias: row.pluralAlias,
			locale: row.locale,
			scopeRank: row.defaultForLocale ? 0 : 1
		}));
	const spoken = names.filter(({ locale }) => ranks.has(locale));
	const inLanguage = bestByKey(spoken, ({ id }) => id, ranks);
	const inAny = bestByKey(names, ({ id }) => id, ranks);
	const all = Map.groupBy(spoken, ({ id }) => id);
	const best = (id: string) => inLanguage.get(id) ?? inAny.get(id);
	return {
		best,
		ids: () => new Set(names.map(({ id }) => id)),
		label: (id: string) => best(id)?.alias ?? labelFromId(id),
		keywords: (id: string) =>
			(all.get(id) ?? []).flatMap(({ alias, pluralAlias }) => [alias, pluralAlias ?? alias])
	};
};

/** What a household calls a food: "onion", and "onions" for more of them. */
export interface FoodName {
	readonly one: string;
	readonly other: string;
}

/**
 * The household's name for every food, by ID. It also names foods whose submitter has left, because
 * the household's own records can still use them.
 */
export const readFoodNames = async (
	database: MaalDatabase,
	{ householdId, locale }: Pick<HouseholdReader, 'householdId' | 'locale'>
): Promise<Record<string, FoodName>> => {
	const ranks = localeRank(locale);
	const aliases = (await readFoodAliases(database, ranks.keys()))
		.filter(showsInHousehold(householdId))
		.filter(({ deletedAt }) => deletedAt === null);
	const names = namesOf(aliases, ({ foodId }) => foodId, ranks);
	return Object.fromEntries(
		[...names.ids()].map((id) => {
			const { alias, pluralAlias } = names.best(id)!;
			return [id, { one: alias, other: pluralAlias ?? alias }];
		})
	);
};

const byLabel = (left: TaxonomyOption, right: TaxonomyOption) =>
	left.label.localeCompare(right.label);

/** One option for each name of each food or unit. */
const nameOptions = <T extends UnitAlias | FoodAlias>(
	aliases: readonly T[],
	idOf: (row: T) => string
): TaxonomyOption[] =>
	[...new Map(aliases.map((row) => [`${idOf(row)}\u0000${row.alias}`, row])).values()]
		.map((row) => ({ value: row.alias, label: row.alias, of: idOf(row) }))
		.toSorted(byLabel);

/** The units people can pick. It reads no food names, so it is quick, also while they install. */
export const loadUnitOptions = async (
	database: MaalDatabase,
	params: HouseholdReader
): Promise<UnitOptions> => {
	const effective = await loadEffectiveTaxonomyPreferences(database, params);
	const ranks = localeRank(params.locale);
	const usable = await usableInHousehold(database, params);
	const [units, unitAliases] = await Promise.all([
		database.units.toArray().then(usable),
		readUnitAliases(database, ranks.keys()).then(usable)
	]);
	const offeredAliases = unitAliases.filter(isOffered(ranks));
	const names = namesOf(unitAliases, ({ unitId }) => unitId, ranks);
	const unitOption = ({ id, baseUnitId }: { id: string; baseUnitId: string }): TaxonomyOption => ({
		value: id,
		label: names.label(id),
		keywords: [...wordsOfId(id), ...wordsOfId(baseUnitId), ...names.keywords(id)]
	});
	const measureUnitOptions = units.map(unitOption).toSorted(byLabel);
	// The form shows the first option until someone picks one, so the units amounts already show in
	// go first.
	const preset = (baseUnitId: string) => {
		const regional = effective.regionalUnits[baseUnitId] ?? [];
		const order = (unitId: string) =>
			regional.includes(unitId) ? regional.indexOf(unitId) : regional.length;
		return offeredAliases
			.filter((alias) => alias.baseUnitId === baseUnitId)
			.toSorted((left, right) => order(left.unitId) - order(right.unitId))
			.map((alias) => ({ value: alias.alias, label: alias.alias }))
			.filter(
				(option, index, rows) => rows.findIndex(({ value }) => value === option.value) === index
			);
	};
	const sizeUnitIds = new Set(
		[VOLUME_FAMILY, WEIGHT_FAMILY].flatMap((family) => [
			...(effective.unitChoices[family]?.unitIds ?? []),
			...(effective.regionalUnits[family] ?? [])
		])
	);
	const families = new Map(units.map((unit) => [unit.id, unit.baseUnitId]));

	return {
		weightPresetOptions: preset(WEIGHT_FAMILY),
		volumePresetOptions: preset(VOLUME_FAMILY),
		temperaturePresetOptions: preset(TEMPERATURE_FAMILY),
		baseUnitOptions: measureUnitOptions.filter(
			(unit) =>
				!PRESET_BASE_UNIT_IDS.has(unit.value) &&
				units.some((row) => row.id === unit.value && row.id === row.baseUnitId)
		),
		unitAliasOptions: nameOptions(offeredAliases, ({ baseUnitId }) => baseUnitId),
		measureUnitOptions,
		ingredientUnitOptions: measureUnitOptions.filter(({ value }) => {
			const family = families.get(value);
			return family !== TEMPERATURE_FAMILY && family !== DURATION_FAMILY;
		}),
		sizeUnitOptions: [...sizeUnitIds].flatMap((id) => {
			const baseUnitId = families.get(id);
			return baseUnitId === undefined ? [] : [unitOption({ id, baseUnitId })];
		})
	};
};

/** The foods people can pick. It reads many names, so nothing else should wait for it. */
export const loadFoodOptions = async (
	database: MaalDatabase,
	params: HouseholdReader
): Promise<FoodOptions> => {
	const effective = await loadEffectiveTaxonomyPreferences(database, params);
	const ranks = localeRank(params.locale);
	const usable = await usableInHousehold(database, params);
	const [foods, foodAliases] = await Promise.all([
		database.foods.toArray().then(usable),
		readFoodAliases(database, ranks.keys()).then(usable)
	]);
	const names = namesOf(foodAliases, ({ foodId }) => foodId, ranks);
	return {
		foodOptions: foods
			.filter((food) => food.mergedIntoId === null)
			.map(({ id }) => ({
				value: id,
				label: effective.foods[id]?.name ?? names.label(id),
				keywords: [...wordsOfId(id), ...names.keywords(id)]
			}))
			.toSorted(byLabel),
		foodAliasOptions: nameOptions(foodAliases.filter(isOffered(ranks)), ({ foodId }) => foodId)
	};
};
