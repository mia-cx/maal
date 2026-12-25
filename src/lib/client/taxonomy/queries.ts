import { Schema } from 'effect';

import type { MaalDatabase } from '$lib/client/local/database.js';
import {
	TEMPERATURE_FAMILY,
	VOLUME_FAMILY,
	WEIGHT_FAMILY
} from '$lib/domain/taxonomy/regional-units.js';
import { TaxonomySnapshotSchema, type TaxonomySnapshot } from '$lib/domain/taxonomy/schema.js';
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

export const readTaxonomySnapshot = async (database: MaalDatabase): Promise<TaxonomySnapshot> => {
	return database.transaction(
		'r',
		[
			database.foods,
			database.foodAliases,
			database.foodWeights,
			database.units,
			database.unitAliases,
			database.userFoodPreferences,
			database.userFoodDisplayPreferences,
			database.householdFoodDisplayPreferences,
			database.userUnitDisplayPreferences,
			database.householdUnitDisplayPreferences
		],
		async () => {
			const [
				foods,
				foodAliases,
				foodWeights,
				units,
				unitAliases,
				userFoodPreferences,
				userFoodDisplayPreferences,
				householdFoodDisplayPreferences,
				userUnitDisplayPreferences,
				householdUnitDisplayPreferences
			] = await Promise.all([
				database.foods.toArray(),
				database.foodAliases.toArray(),
				database.foodWeights.toArray(),
				database.units.toArray(),
				database.unitAliases.toArray(),
				database.userFoodPreferences.toArray(),
				database.userFoodDisplayPreferences.toArray(),
				database.householdFoodDisplayPreferences.toArray(),
				database.userUnitDisplayPreferences.toArray(),
				database.householdUnitDisplayPreferences.toArray()
			]);
			return Schema.decodeUnknownSync(TaxonomySnapshotSchema)({
				foods,
				foodAliases,
				foodWeights,
				units,
				unitAliases,
				userFoodPreferences,
				userFoodDisplayPreferences,
				householdFoodDisplayPreferences,
				userUnitDisplayPreferences,
				householdUnitDisplayPreferences
			});
		}
	);
};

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
 * Keeps the catalog rows someone in this household can pick. Look a row up by ID in the whole
 * snapshot instead: a meal may still use one its submitter left.
 */
export const usableCatalog = async (
	database: MaalDatabase,
	snapshot: TaxonomySnapshot,
	params: { workosUserId: string; householdId: string }
): Promise<Pick<TaxonomySnapshot, 'units' | 'unitAliases' | 'foods' | 'foodAliases'>> => {
	const usable = usableRows(
		params.workosUserId,
		await database.memberships.where('householdId').equals(params.householdId).toArray()
	);
	return {
		units: usable(snapshot.units),
		unitAliases: usable(snapshot.unitAliases),
		foods: usable(snapshot.foods).filter((food) => food.mergedIntoId === null),
		foodAliases: usable(snapshot.foodAliases)
	};
};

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
	const snapshot = await readTaxonomySnapshot(database);
	const effective = await loadEffectiveTaxonomyPreferences(database, params);
	const ranks = localeRank(params.locale);
	const catalog = await usableCatalog(database, snapshot, params);
	const globalUnitAliases = catalog.unitAliases.filter((row) => row.sourceDomain === null);
	const globalFoodAliases = catalog.foodAliases.filter((row) => row.sourceDomain === null);
	const unitLabels = bestByKey(
		globalUnitAliases
			.filter((row) => ranks.has(row.locale))
			.map((row) => ({ ...row, scopeRank: row.defaultForLocale ? 0 : 1 })),
		(row) => row.unitId,
		ranks
	);
	const foodLabels = bestByKey(
		globalFoodAliases
			.filter((row) => ranks.has(row.locale))
			.map((row) => ({ ...row, scopeRank: row.defaultForLocale ? 0 : 1 })),
		(row) => row.foodId,
		ranks
	);
	const unitOption = (id: string, baseUnitId: string, label?: string): TaxonomyOption => ({
		value: id,
		label: label ?? labelFromId(id),
		keywords: [id, baseUnitId, labelFromId(id)]
	});
	const measureUnitOptions = [
		...catalog.units.map((unit) =>
			unitOption(unit.id, unit.baseUnitId, unitLabels.get(unit.id)?.alias)
		)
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
			.filter((alias) => alias.baseUnitId === baseUnitId && ranks.has(alias.locale))
			.toSorted((left, right) => order(left.unitId) - order(right.unitId))
			.map((alias) => ({ value: alias.alias, label: alias.alias }))
			.filter(
				(option, index, rows) => rows.findIndex(({ value }) => value === option.value) === index
			);
	};
	const foodOptions = [
		...catalog.foods.map((food) => ({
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
				snapshot.units.some((row) => row.id === unit.value && row.id === row.baseUnitId)
		),
		unitAliasOptions: aliases.sort((left, right) => left.label.localeCompare(right.label)),
		measureUnitOptions,
		foodOptions,
		foodAliasOptions: [...new Set(globalFoodAliases.map((alias) => alias.alias))]
			.map((alias) => ({ value: alias, label: alias }))
			.sort((left, right) => left.label.localeCompare(right.label))
	};
};
