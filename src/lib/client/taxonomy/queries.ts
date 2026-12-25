import type { MaalDatabase } from '$lib/client/local/database.js';
import {
	TEMPERATURE_FAMILY,
	VOLUME_FAMILY,
	WEIGHT_FAMILY
} from '$lib/domain/taxonomy/regional-units.js';
import { byScopeAndLocale, localeRank } from '$lib/taxonomy/aliases.js';

import { loadEffectiveTaxonomyPreferences } from './effective-preferences.js';
import { usableRows } from './usable-catalog.js';

export interface TaxonomyOption {
	value: string;
	label: string;
	keywords?: readonly string[];
}

export interface TaxonomyOptions {
	weightPresetOptions: readonly TaxonomyOption[];
	volumePresetOptions: readonly TaxonomyOption[];
	temperaturePresetOptions: readonly TaxonomyOption[];
	baseUnitOptions: readonly TaxonomyOption[];
	unitAliasOptions: readonly TaxonomyOption[];
	measureUnitOptions: readonly TaxonomyOption[];
	foodOptions: readonly TaxonomyOption[];
	foodAliasOptions: readonly TaxonomyOption[];
}

const bestByKey = <T extends { locale: string; scopeRank: number }, K>(
	rows: readonly T[],
	key: (row: T) => K,
	ranks: Map<string, number>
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

/** Weight, volume, and temperature have their own setting, so they are not unit overrides too. */
export const PRESET_BASE_UNIT_IDS: ReadonlySet<string> = new Set([
	WEIGHT_FAMILY,
	VOLUME_FAMILY,
	TEMPERATURE_FAMILY
]);

export const loadTaxonomyOptions = async (
	database: MaalDatabase,
	params: { workosUserId: string; householdId: string; locale: string }
): Promise<TaxonomyOptions> => {
	const effective = await loadEffectiveTaxonomyPreferences(database, params);
	const ranks = localeRank(params.locale);
	const usable = await usableInHousehold(database, params);
	// A saved name must be in a language this household reads, so names in others are no choice.
	const isOffered = (row: { sourceDomain: string | null; locale: string }) =>
		row.sourceDomain === null && ranks.has(row.locale);
	const [units, globalUnitAliases, foods, globalFoodAliases] = await Promise.all([
		database.units.toArray().then(usable),
		database.unitAliases.filter(isOffered).toArray().then(usable),
		database.foods
			.filter((food) => food.mergedIntoId === null)
			.toArray()
			.then(usable),
		database.foodAliases.filter(isOffered).toArray().then(usable)
	]);
	const unitLabels = bestByKey(
		globalUnitAliases.map((row) => ({ ...row, scopeRank: row.defaultForLocale ? 0 : 1 })),
		(row) => row.unitId,
		ranks
	);
	const foodLabels = bestByKey(
		globalFoodAliases.map((row) => ({ ...row, scopeRank: row.defaultForLocale ? 0 : 1 })),
		(row) => row.foodId,
		ranks
	);
	const unitOption = (id: string, baseUnitId: string, label?: string): TaxonomyOption => ({
		value: id,
		label: label ?? labelFromId(id),
		keywords: [id, baseUnitId, labelFromId(id)]
	});
	const measureUnitOptions = [
		...units.map((unit) => unitOption(unit.id, unit.baseUnitId, unitLabels.get(unit.id)?.alias))
	].sort((left, right) => left.label.localeCompare(right.label));
	const aliases = [...new Set(globalUnitAliases.map((alias) => alias.alias))].map((alias) => ({
		value: alias,
		label: alias
	}));
	// The form shows the first option until someone picks one, so the units amounts already show in
	// go first.
	const preset = (baseUnitId: string) => {
		const regional = effective.regionalUnits[baseUnitId] ?? [];
		const order = (unitId: string) =>
			regional.includes(unitId) ? regional.indexOf(unitId) : regional.length;
		return globalUnitAliases
			.filter((alias) => alias.baseUnitId === baseUnitId)
			.toSorted((left, right) => order(left.unitId) - order(right.unitId))
			.map((alias) => ({ value: alias.alias, label: alias.alias }))
			.filter(
				(option, index, rows) => rows.findIndex(({ value }) => value === option.value) === index
			);
	};
	const foodOptions = [
		...foods.map((food) => ({
			value: food.id,
			label:
				effective.foods[food.id]?.name ?? foodLabels.get(food.id)?.alias ?? labelFromId(food.id),
			keywords: [food.id, labelFromId(food.id)]
		}))
	].sort((left, right) => left.label.localeCompare(right.label));

	return {
		weightPresetOptions: preset(WEIGHT_FAMILY),
		volumePresetOptions: preset(VOLUME_FAMILY),
		temperaturePresetOptions: preset(TEMPERATURE_FAMILY),
		baseUnitOptions: measureUnitOptions.filter(
			(unit) =>
				!PRESET_BASE_UNIT_IDS.has(unit.value) &&
				units.some((row) => row.id === unit.value && row.id === row.baseUnitId)
		),
		unitAliasOptions: aliases.sort((left, right) => left.label.localeCompare(right.label)),
		measureUnitOptions,
		foodOptions,
		foodAliasOptions: [...new Set(globalFoodAliases.map((alias) => alias.alias))]
			.map((alias) => ({ value: alias, label: alias }))
			.sort((left, right) => left.label.localeCompare(right.label))
	};
};
