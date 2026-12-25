import { showsInHousehold } from '$lib/client/local/catalog-usage.js';
import { catalogReady, unitsReady, type MaalDatabase } from '$lib/client/local/database.js';
import { regionalUnitsFor } from '$lib/domain/taxonomy/regional-units.js';
import type { CatalogRow, FoodWeight, UnitAlias } from '$lib/domain/taxonomy/schema.js';
import type { RecipeCatalog } from '$lib/recipes/source-normalization.js';
import { localeRank, normalizedAlias } from '$lib/taxonomy/aliases.js';
import type { EffectiveTaxonomyPreferences, FoodMeasures } from '$lib/taxonomy/preferences.js';

import { usableRows } from './usable-catalog.js';

const active = <T extends { deletedAt: string | null }>(rows: readonly T[]): T[] =>
	rows.filter((row) => row.deletedAt === null);

/** Orders names for display: the closest locale, then names in production, then the default one. */
const byDisplayOrder =
	(ranks: ReadonlyMap<string, number>) =>
	(left: UnitAlias, right: UnitAlias): number =>
		(ranks.get(left.locale) ?? ranks.size) - (ranks.get(right.locale) ?? ranks.size) ||
		Number(left.status === 'in_review') - Number(right.status === 'in_review') ||
		Number(right.defaultForLocale) - Number(left.defaultForLocale);

/**
 * The region's own version of a unit: where the catalog says a "cup" is 250 ml in en-AU, people in
 * Australia get that cup rather than the American one.
 */
const regionalUnitId = (
	unitId: string,
	aliases: readonly UnitAlias[],
	ranks: ReadonlyMap<string, number>
): string => {
	const names = new Set(
		aliases
			.filter((row) => row.unitId === unitId && row.locale === 'en-US')
			.map(({ alias }) => normalizedAlias(alias))
	);
	const baseUnitId = aliases.find((row) => row.unitId === unitId)?.baseUnitId;
	const own = aliases.find(
		(row) =>
			ranks.get(row.locale) === 0 &&
			row.baseUnitId === baseUnitId &&
			names.has(normalizedAlias(row.alias))
	);
	return own?.unitId ?? unitId;
};

/** Reads how this person sees amounts and foods. Nothing here is stored (spec §5.5). */
export const loadEffectiveTaxonomyPreferences = async (
	database: MaalDatabase,
	{
		workosUserId,
		householdId,
		locale
	}: { workosUserId: string; householdId: string; locale: string }
): Promise<EffectiveTaxonomyPreferences> => {
	const showsHere = showsInHousehold(householdId);
	const activeHere = <T extends CatalogRow>(rows: readonly T[]) => active(rows).filter(showsHere);
	const [
		memberships,
		units,
		unitAliases,
		foods,
		foodWeights,
		ownUnits,
		sharedUnits,
		ownFoods,
		sharedFoods,
		tastes
	] = await Promise.all([
		database.memberships.where('householdId').equals(householdId).toArray(),
		// Filtering in the database reads one row at a time, which is slow for this many.
		database.units.toArray().then(activeHere),
		database.unitAliases.toArray().then(activeHere),
		database.foods.toArray().then(activeHere),
		database.foodWeights.toArray().then((rows) => rows.filter(showsHere)),
		database.userUnitDisplayPreferences.where({ workosUserId }).toArray().then(active),
		database.householdUnitDisplayPreferences.where({ householdId }).toArray().then(active),
		database.userFoodDisplayPreferences.where({ workosUserId }).toArray().then(active),
		database.householdFoodDisplayPreferences.where({ householdId }).toArray().then(active),
		database.userFoodPreferences.where({ workosUserId }).toArray().then(active)
	]);
	const ranks = localeRank(locale);
	/** The rows of the closest locale that has any. */
	const closest = <T extends { locale: string }>(rows: readonly T[]): T[] => {
		const best = Math.min(...rows.map((row) => ranks.get(row.locale) ?? Infinity));
		return rows.filter((row) => ranks.get(row.locale) === best);
	};
	const usable = usableRows(workosUserId, memberships);
	const names = usable(unitAliases)
		.filter(({ sourceDomain }) => sourceDomain === null)
		.toSorted(byDisplayOrder(ranks));

	const unitLabels: Record<string, EffectiveTaxonomyPreferences['unitLabels'][string]> = {};
	const label = (row: UnitAlias, chosen: boolean) => ({
		one: row.alias,
		other: row.pluralAlias ?? row.alias,
		locale: row.locale,
		chosen
	});
	// A meal can use a unit whose submitter left the household, so any name is better than none.
	for (const row of [...names, ...unitAliases]) unitLabels[row.unitId] ??= label(row, false);

	const unitChoices: Record<string, EffectiveTaxonomyPreferences['unitChoices'][string]> = {};
	const aliasById = new Map(unitAliases.map((row) => [row.id, row]));
	const known = new Set(units.map(({ id }) => id));
	for (const family of new Set([...ownUnits, ...sharedUnits].map((row) => row.baseUnitId))) {
		const chosenIn = (rows: typeof ownUnits | typeof sharedUnits) =>
			closest(
				rows
					.filter((row) => row.baseUnitId === family && known.has(row.preferredUnitId))
					.map(({ locale: rowLocale, preferredUnitId, preferredUnitAliasId }) => ({
						locale: rowLocale,
						preferredUnitId,
						preferredUnitAliasId
					}))
			);
		const own = chosenIn(ownUnits);
		const chosen = own.length > 0 ? own : chosenIn(sharedUnits);
		if (chosen.length === 0) continue;
		unitChoices[family] = {
			unitIds: chosen.map(({ preferredUnitId }) => preferredUnitId),
			chosenBy: own.length > 0 ? 'person' : 'household'
		};
		for (const { preferredUnitId, preferredUnitAliasId } of chosen) {
			const alias = aliasById.get(preferredUnitAliasId ?? '');
			if (alias) unitLabels[preferredUnitId] = label(alias, true);
		}
	}

	const foodById = new Map(foods.map((food) => [food.id, food]));
	/** The food that replaced a duplicate, however often it was merged. */
	const current = (foodId: string): string => {
		const seen = new Set<string>();
		let id = foodId;
		while (!seen.has(id)) {
			seen.add(id);
			id = foodById.get(id)?.mergedIntoId ?? id;
		}
		return id;
	};
	const weights = new Map<string, Map<string, FoodWeight>>();
	for (const row of usable(foodWeights)) {
		const foodId = current(row.foodId);
		const ofFood = weights.get(foodId) ?? new Map<string, FoodWeight>();
		weights.set(foodId, ofFood);
		if (row.status === 'in_production' || !ofFood.has(row.unitId)) ofFood.set(row.unitId, row);
	}
	const foodChoice = (foodId: string) =>
		closest(ownFoods.filter((row) => current(row.foodId) === foodId))[0] ??
		closest(sharedFoods.filter((row) => current(row.foodId) === foodId))[0];
	const chosenFoods = new Map(
		[...new Set([...ownFoods, ...sharedFoods].map((row) => current(row.foodId)))].flatMap(
			(foodId) => {
				const choice = foodChoice(foodId);
				return choice ? [[foodId, choice] as const] : [];
			}
		)
	);
	// Even an empty read of the food names waits for the batch that is installing.
	const foodAliases =
		chosenFoods.size === 0
			? []
			: await database.foodAliases.bulkGet(
					[...chosenFoods.values()].map(({ preferredFoodAliasId }) => preferredFoodAliasId ?? '')
				);
	const foodNameById = new Map(
		foodAliases.flatMap((row) =>
			row && row.deletedAt === null && showsHere(row) ? [[row.id, row.alias]] : []
		)
	);
	const measuresOf = (foodId: string): FoodMeasures => {
		const choice = chosenFoods.get(foodId);
		return {
			name: foodNameById.get(choice?.preferredFoodAliasId ?? '') ?? null,
			preferredUnitId: choice?.preferredMeasureUnitId ?? null,
			defaultUnitId: foodById.get(foodId)?.defaultMeasureUnitId ?? null,
			weights: [...(weights.get(foodId)?.values() ?? [])].map(({ unitId, grams }) => ({
				unitId,
				grams
			}))
		};
	};

	return {
		locale,
		units: Object.fromEntries(
			units.map(({ id, baseUnitId, toBaseFactor, toBaseOffset }) => [
				id,
				{ baseUnitId, toBaseFactor, toBaseOffset }
			])
		),
		unitNames: names.map(({ unitId, alias, pluralAlias, locale: rowLocale, status }) => ({
			id: unitId,
			alias,
			pluralAlias,
			locale: rowLocale,
			status
		})),
		unitLabels,
		unitChoices,
		regionalUnits: Object.fromEntries(
			Object.entries(regionalUnitsFor(locale)).map(([family, unitIds]) => [
				family,
				unitIds.map((unitId) => regionalUnitId(unitId, names, ranks))
			])
		),
		foods: Object.fromEntries(
			foods
				.map(({ id }) => [id, measuresOf(current(id))] as const)
				.filter(
					([, food]) =>
						food.weights.length > 0 || food.name || food.preferredUnitId || food.defaultUnitId
				)
		),
		foodPreferences: Object.fromEntries(
			tastes.map(({ foodId, preference, reason }) => [
				foodId,
				{ preference, ...(reason ? { reason } : {}) }
			])
		)
	};
};

/**
 * The part of the catalog a save reads: amounts, units and temperatures, and of the foods only those
 * someone picked for a line. The words of the other lines get their foods after the save, with
 * `linkRecipeFoods`, so nobody waits for thousands of names.
 */
export const loadUnitCatalog = async (
	database: MaalDatabase,
	workosUserId: string,
	lines: readonly { readonly foodId?: string }[] = []
): Promise<RecipeCatalog> => {
	await unitsReady(database);
	const picked = lines.flatMap(({ foodId }) => foodId ?? []);
	const [memberships, units, unitAliases, foods] = await Promise.all([
		database.memberships.toArray(),
		database.units.toArray(),
		database.unitAliases.toArray(),
		// Even an empty read of the foods waits for the batch that is installing.
		picked.length === 0 ? [] : database.foods.bulkGet(picked)
	]);
	const usable = usableRows(workosUserId, memberships);
	return {
		units: usable(units),
		unitAliases: usable(unitAliases),
		foods: usable(foods.flatMap((food) => food ?? [])),
		foodAliases: []
	};
};

/**
 * The whole catalog that someone's recipes are read with: also what their households have in review.
 * It waits until the foods are installed, so never call it while a person waits.
 */
export const loadRecipeCatalog = async (
	database: MaalDatabase,
	workosUserId: string
): Promise<RecipeCatalog> => {
	await catalogReady(database);
	const [memberships, units, unitAliases, foods, foodAliases] = await Promise.all([
		database.memberships.toArray(),
		database.units.toArray(),
		database.unitAliases.toArray(),
		database.foods.toArray(),
		database.foodAliases.toArray()
	]);
	const usable = usableRows(workosUserId, memberships);
	return {
		units: usable(units),
		unitAliases: usable(unitAliases),
		foods: usable(foods),
		foodAliases: usable(foodAliases)
	};
};
