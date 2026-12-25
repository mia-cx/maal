import type { MaalDatabase } from '$lib/client/local/database.js';
import {
	DURATION_FAMILY,
	TEMPERATURE_FAMILY,
	VOLUME_FAMILY,
	WEIGHT_FAMILY
} from '$lib/domain/taxonomy/regional-units.js';
import { isShippedId, type FoodAlias, type UnitAlias } from '$lib/domain/taxonomy/schema.js';
import { byScopeAndLocale, localeRank } from '$lib/taxonomy/aliases.js';

import { loadEffectiveTaxonomyPreferences } from './effective-preferences.js';
import { usableRows } from './usable-catalog.js';

export interface TaxonomyOption {
	value: string;
	label: string;
	keywords?: readonly string[];
	/** The base unit or food that this name belongs to. */
	of?: string;
}

export interface TaxonomyOptions {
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
	foodOptions: readonly TaxonomyOption[];
	foodAliasOptions: readonly TaxonomyOption[];
}

export const emptyTaxonomyOptions = (): TaxonomyOptions => ({
	weightPresetOptions: [],
	volumePresetOptions: [],
	temperaturePresetOptions: [],
	baseUnitOptions: [],
	unitAliasOptions: [],
	measureUnitOptions: [],
	ingredientUnitOptions: [],
	sizeUnitOptions: [],
	foodOptions: [],
	foodAliasOptions: []
});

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

const wordsOfId = (id: string): string[] => (isShippedId(id) ? [labelFromId(id)] : []);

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
	const isOffered = ({ locale }: { locale: string }) => ranks.has(locale);
	// Shipped names come in every language, so read only the names that can label something here.
	const canLabel = (row: UnitAlias | FoodAlias) =>
		row.sourceDomain === null && (isOffered(row) || row.status === 'in_review');
	const [units, globalUnitAliases, foods, globalFoodAliases] = await Promise.all([
		database.units.toArray().then(usable),
		database.unitAliases.filter(canLabel).toArray().then(usable),
		database.foods
			.filter((food) => food.mergedIntoId === null)
			.toArray()
			.then(usable),
		database.foodAliases.filter(canLabel).toArray().then(usable)
	]);
	const offeredUnitAliases = globalUnitAliases.filter(isOffered);
	/**
	 * The names of each food or unit: the one to show, and all to search by. A housemate can add one
	 * in another language, and any name says more than an ID.
	 */
	const namesOf = (
		aliases: readonly Pick<UnitAlias, 'alias' | 'pluralAlias' | 'locale' | 'defaultForLocale'>[],
		ids: readonly string[]
	) => {
		const names = aliases.map(({ alias, pluralAlias, locale, defaultForLocale }, index) => ({
			id: ids[index]!,
			alias,
			pluralAlias,
			locale,
			scopeRank: defaultForLocale ? 0 : 1
		}));
		const spoken = names.filter(isOffered);
		const inLanguage = bestByKey(spoken, ({ id }) => id, ranks);
		const inAny = bestByKey(names, ({ id }) => id, ranks);
		const all = Map.groupBy(spoken, ({ id }) => id);
		return {
			label: (id: string) => (inLanguage.get(id) ?? inAny.get(id))?.alias ?? labelFromId(id),
			keywords: (id: string) =>
				(all.get(id) ?? []).flatMap(({ alias, pluralAlias }) => [alias, pluralAlias ?? alias])
		};
	};
	const unitNames = namesOf(
		globalUnitAliases,
		globalUnitAliases.map(({ unitId }) => unitId)
	);
	const foodNames = namesOf(
		globalFoodAliases,
		globalFoodAliases.map(({ foodId }) => foodId)
	);
	const unitOption = ({ id, baseUnitId }: { id: string; baseUnitId: string }): TaxonomyOption => ({
		value: id,
		label: unitNames.label(id),
		keywords: [...wordsOfId(id), ...wordsOfId(baseUnitId), ...unitNames.keywords(id)]
	});
	const byLabel = (left: TaxonomyOption, right: TaxonomyOption) =>
		left.label.localeCompare(right.label);
	const measureUnitOptions = units.map(unitOption).toSorted(byLabel);
	const nameOptions = (names: readonly { alias: string; of: string }[]): TaxonomyOption[] =>
		[...new Map(names.map((name) => [`${name.of}\u0000${name.alias}`, name])).values()]
			.map(({ alias, of }) => ({ value: alias, label: alias, of }))
			.toSorted(byLabel);
	// The form shows the first option until someone picks one, so the units amounts already show in
	// go first.
	const preset = (baseUnitId: string) => {
		const regional = effective.regionalUnits[baseUnitId] ?? [];
		const order = (unitId: string) =>
			regional.includes(unitId) ? regional.indexOf(unitId) : regional.length;
		return offeredUnitAliases
			.filter((alias) => alias.baseUnitId === baseUnitId)
			.toSorted((left, right) => order(left.unitId) - order(right.unitId))
			.map((alias) => ({ value: alias.alias, label: alias.alias }))
			.filter(
				(option, index, rows) => rows.findIndex(({ value }) => value === option.value) === index
			);
	};
	const foodOptions = foods
		.map(({ id }) => ({
			value: id,
			label: effective.foods[id]?.name ?? foodNames.label(id),
			keywords: [...wordsOfId(id), ...foodNames.keywords(id)]
		}))
		.toSorted(byLabel);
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
		unitAliasOptions: nameOptions(
			offeredUnitAliases.map(({ alias, baseUnitId }) => ({ alias, of: baseUnitId }))
		),
		measureUnitOptions,
		ingredientUnitOptions: measureUnitOptions.filter(({ value }) => {
			const family = families.get(value);
			return family !== TEMPERATURE_FAMILY && family !== DURATION_FAMILY;
		}),
		sizeUnitOptions: [...sizeUnitIds].flatMap((id) => {
			const baseUnitId = families.get(id);
			return baseUnitId === undefined ? [] : [unitOption({ id, baseUnitId })];
		}),
		foodOptions,
		foodAliasOptions: nameOptions(
			globalFoodAliases.filter(isOffered).map(({ alias, foodId }) => ({ alias, of: foodId }))
		)
	};
};
