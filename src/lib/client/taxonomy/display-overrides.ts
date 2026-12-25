import { Schema } from 'effect';

import { createDecodedLiveQuery } from '$lib/client/local/live-query.js';
import { catalogReady, unitsReady, type MaalDatabase } from '$lib/client/local/database.js';
import { derivedId } from '$lib/domain/contracts/derived-id.js';
import { TaxonomyInvariantError } from '$lib/domain/contracts/errors.js';
import {
	TEMPERATURE_FAMILY,
	VOLUME_FAMILY,
	WEIGHT_FAMILY
} from '$lib/domain/taxonomy/regional-units.js';
import type { FoodAlias, UnitAlias } from '$lib/domain/taxonomy/schema.js';
import { localeFallbacks, localeRank, normalizedAlias } from '$lib/taxonomy/aliases.js';

import {
	deleteTaxonomyRecord,
	submitCatalogRow,
	upsertTaxonomyRecord,
	type TaxonomyCommandContext
} from './commands.js';
import {
	PRESET_BASE_UNIT_IDS,
	loadFoodOptions,
	loadUnitOptions,
	usableInHousehold,
	type FoodOptions,
	type UnitOptions
} from './queries.js';

export type UnitOverrideInput = { baseUnit: string; preferredUnitAlias: string };
export type IngredientOverrideInput = {
	baseFood: string;
	preferredFoodAlias: string;
	preferredMeasureUnit: string;
};
export type DisplayOverrideRows = {
	preferredMassUnit?: string;
	preferredVolumeUnit?: string;
	preferredTemperatureUnit?: string;
	unitOverrides: readonly (UnitOverrideInput & { id: string })[];
	ingredientOverrides: readonly (IngredientOverrideInput & { id: string })[];
};

export type HouseholdTaxonomyEditorView = {
	displayOverrideRows: DisplayOverrideRows;
	unitOptions: UnitOptions;
};

export type HouseholdTaxonomyEditorParams = {
	workosUserId: string;
	householdId: string;
	locale: string;
};

export type SaveHouseholdDisplayOverridesInput = {
	preferredMassUnit: string;
	preferredVolumeUnit: string;
	preferredTemperatureUnit: string;
	unitOverrides: readonly UnitOverrideInput[];
	ingredientOverrides: readonly IngredientOverrideInput[];
};

const TaxonomyOptionSchema = Schema.Struct({
	value: Schema.String,
	label: Schema.String,
	keywords: Schema.optional(Schema.Array(Schema.String)),
	of: Schema.optional(Schema.String)
});

export const UnitOptionsSchema = Schema.Struct({
	weightPresetOptions: Schema.Array(TaxonomyOptionSchema),
	volumePresetOptions: Schema.Array(TaxonomyOptionSchema),
	temperaturePresetOptions: Schema.Array(TaxonomyOptionSchema),
	baseUnitOptions: Schema.Array(TaxonomyOptionSchema),
	unitAliasOptions: Schema.Array(TaxonomyOptionSchema),
	measureUnitOptions: Schema.Array(TaxonomyOptionSchema),
	ingredientUnitOptions: Schema.Array(TaxonomyOptionSchema),
	sizeUnitOptions: Schema.Array(TaxonomyOptionSchema)
});

export const FoodOptionsSchema = Schema.Struct({
	foodOptions: Schema.Array(TaxonomyOptionSchema),
	foodAliasOptions: Schema.Array(TaxonomyOptionSchema)
});

const DisplayOverrideRowsSchema = Schema.Struct({
	preferredMassUnit: Schema.optional(Schema.String),
	preferredVolumeUnit: Schema.optional(Schema.String),
	preferredTemperatureUnit: Schema.optional(Schema.String),
	unitOverrides: Schema.Array(
		Schema.Struct({ id: Schema.String, baseUnit: Schema.String, preferredUnitAlias: Schema.String })
	),
	ingredientOverrides: Schema.Array(
		Schema.Struct({
			id: Schema.String,
			baseFood: Schema.String,
			preferredFoodAlias: Schema.String,
			preferredMeasureUnit: Schema.String
		})
	)
});

const HouseholdTaxonomyEditorViewSchema = Schema.Struct({
	displayOverrideRows: DisplayOverrideRowsSchema,
	unitOptions: UnitOptionsSchema
});

export const emptyHouseholdTaxonomyEditorView = (): HouseholdTaxonomyEditorView => ({
	displayOverrideRows: { unitOverrides: [], ingredientOverrides: [] },
	unitOptions: {
		weightPresetOptions: [],
		volumePresetOptions: [],
		temperaturePresetOptions: [],
		baseUnitOptions: [],
		unitAliasOptions: [],
		measureUnitOptions: [],
		ingredientUnitOptions: [],
		sizeUnitOptions: []
	}
});

export const emptyFoodOptions = (): FoodOptions => ({ foodOptions: [], foodAliasOptions: [] });

const active = <T extends { deletedAt: string | null }>(rows: readonly T[]): T[] =>
	rows.filter((row) => row.deletedAt === null);

const bestLocaleRow = <T extends { locale: string }>(
	rows: readonly T[],
	locale: string
): T | undefined => {
	const ranks = localeRank(locale);
	return [...rows].sort(
		(left, right) => (ranks.get(left.locale) ?? 100) - (ranks.get(right.locale) ?? 100)
	)[0];
};

export const loadDisplayOverrideRows = async (
	database: MaalDatabase,
	householdId: string,
	locale: string
): Promise<DisplayOverrideRows> => {
	const [unitPreferences, foodPreferences] = await Promise.all([
		database.householdUnitDisplayPreferences
			.where('householdId')
			.equals(householdId)
			.filter((row) => row.deletedAt === null && row.locale === locale)
			.toArray(),
		database.householdFoodDisplayPreferences
			.where('householdId')
			.equals(householdId)
			.filter((row) => row.deletedAt === null && row.locale === locale)
			.toArray()
	]);
	const [unitAliases, foodAliases] = await Promise.all([
		database.unitAliases.bulkGet(
			unitPreferences.map(({ preferredUnitAliasId }) => preferredUnitAliasId ?? '')
		),
		// Even an empty read of the food names waits for the batch that is installing.
		foodPreferences.length === 0
			? []
			: database.foodAliases.bulkGet(
					foodPreferences.map(({ preferredFoodAliasId }) => preferredFoodAliasId ?? '')
				)
	]);
	const result: {
		preferredMassUnit?: string;
		preferredVolumeUnit?: string;
		preferredTemperatureUnit?: string;
		unitOverrides: Array<UnitOverrideInput & { id: string }>;
		ingredientOverrides: Array<IngredientOverrideInput & { id: string }>;
	} = { unitOverrides: [], ingredientOverrides: [] };
	for (const [index, row] of unitPreferences.entries()) {
		const alias = unitAliases[index]?.alias;
		if (!alias) continue;
		// The form shows one unit per family: the first, which is also the one amounts display in.
		if (row.baseUnitId === WEIGHT_FAMILY) result.preferredMassUnit ??= alias;
		else if (row.baseUnitId === VOLUME_FAMILY) result.preferredVolumeUnit ??= alias;
		else if (row.baseUnitId === TEMPERATURE_FAMILY) result.preferredTemperatureUnit ??= alias;
		else {
			result.unitOverrides.push({
				id: row.id,
				baseUnit: row.baseUnitId,
				preferredUnitAlias: alias
			});
		}
	}
	for (const [index, row] of foodPreferences.entries()) {
		result.ingredientOverrides.push({
			id: row.id,
			baseFood: row.foodId,
			preferredFoodAlias: foodAliases[index]?.alias ?? '',
			preferredMeasureUnit: row.preferredMeasureUnitId ?? ''
		});
	}
	return result;
};

export const loadHouseholdTaxonomyEditorView = async (
	database: MaalDatabase,
	params: HouseholdTaxonomyEditorParams
): Promise<HouseholdTaxonomyEditorView> => {
	const [displayOverrideRows, unitOptions] = await Promise.all([
		loadDisplayOverrideRows(database, params.householdId, params.locale),
		loadUnitOptions(database, params)
	]);
	return { displayOverrideRows, unitOptions };
};

export const createHouseholdTaxonomyEditorLiveQuery = (
	database: MaalDatabase,
	params: HouseholdTaxonomyEditorParams
) =>
	createDecodedLiveQuery({
		database,
		schema: HouseholdTaxonomyEditorViewSchema,
		initialValue: emptyHouseholdTaxonomyEditorView(),
		query: () => loadHouseholdTaxonomyEditorView(database, params)
	});

/**
 * The foods the settings form offers, apart from its units: reading them is slow. Wait for
 * `catalogReady` first, or this reads them again after every batch of the install.
 */
export const createFoodOptionsLiveQuery = (
	database: MaalDatabase,
	params: HouseholdTaxonomyEditorParams
) =>
	createDecodedLiveQuery({
		database,
		schema: FoodOptionsSchema,
		initialValue: emptyFoodOptions(),
		query: () => loadFoodOptions(database, params)
	});

/**
 * The usable catalog alias this text names, preferring the household's language, then one in
 * production over one in review. A saved name can be in another language. That one must be found too,
 * or saving would submit the text as a new name and share one the household keeps.
 */
const findAlias = <T extends UnitAlias | FoodAlias>(
	rows: readonly T[],
	alias: string,
	locale: string
): T | undefined => {
	const localeSet = new Set(localeFallbacks(locale));
	const matches = rows.filter(
		(row) => row.sourceDomain === null && normalizedAlias(row.alias) === normalizedAlias(alias)
	);
	const spoken = matches.filter((row) => localeSet.has(row.locale));
	const candidates = spoken.length > 0 ? spoken : matches;
	return (
		bestLocaleRow(
			candidates.filter(({ status }) => status === 'in_production'),
			locale
		) ?? bestLocaleRow(candidates, locale)
	);
};

const invalid = (message: string): never => {
	throw new TaxonomyInvariantError({ operation: 'save household taxonomy overrides', message });
};

const sameNames = (left: readonly string[], right: readonly string[]): boolean => {
	const key = (names: readonly string[]) => names.map(normalizedAlias).toSorted().join('\u0000');
	return key(left) === key(right);
};

/**
 * Makes `entered` the units this household uses for a family. When the form still holds the names it
 * `shown`, nothing changes, so units the form has no room for stay. A name its members cannot use
 * yet goes into review.
 */
const saveUnitFamily = async (
	context: TaxonomyCommandContext,
	params: HouseholdTaxonomyEditorParams & {
		baseUnitId: string;
		entered: readonly string[];
		shown: readonly string[];
		/** Every unit name the household can use. */
		names: readonly UnitAlias[];
	}
): Promise<void> => {
	if (sameNames(params.entered, params.shown)) return;
	const { database } = context;
	const { baseUnitId, householdId, locale } = params;
	const saved = await database.householdUnitDisplayPreferences
		.where('householdId')
		.equals(householdId)
		.filter((row) => row.locale === locale && row.baseUnitId === baseUnitId)
		.toArray();
	// A saved name stays the same row, even when its submitter left the household.
	const inUse = (
		await database.unitAliases.bulkGet(
			active(saved).map(({ preferredUnitAliasId }) => preferredUnitAliasId ?? '')
		)
	).filter((row) => row !== undefined);
	const inFamily = params.names.filter((row) => row.baseUnitId === baseUnitId);

	const kept = new Set<string>();
	for (const name of params.entered) {
		const alias =
			findAlias(inUse, name, locale) ??
			findAlias(inFamily, name, locale) ??
			(await submitCatalogRow(context, 'unitAlias', {
				submittedByUserId: params.workosUserId,
				unitId: baseUnitId,
				baseUnitId,
				alias: name,
				pluralAlias: null,
				locale,
				sourceDomain: null,
				defaultForLocale: false
			}));
		const existing = saved.find((row) => row.preferredUnitId === alias.unitId);
		// A household has one row per locale and unit, so two devices that pick a unit must agree on it.
		const id = existing?.id ?? derivedId(householdId, locale, alias.unitId);
		kept.add(id);
		if (existing?.deletedAt === null && existing.preferredUnitAliasId === alias.id) continue;
		await upsertTaxonomyRecord(context, 'householdUnitDisplayPreference', {
			id,
			householdId,
			baseUnitId,
			locale,
			preferredUnitId: alias.unitId,
			preferredUnitAliasId: alias.id
		});
	}
	for (const row of active(saved)) {
		if (!kept.has(row.id)) {
			await deleteTaxonomyRecord(context, 'householdUnitDisplayPreference', row.id);
		}
	}
};

const saveFoodDisplayOverride = async (
	context: TaxonomyCommandContext,
	params: HouseholdTaxonomyEditorParams & { row: IngredientOverrideInput }
): Promise<void> => {
	const baseFood = params.row.baseFood.trim();
	const aliasText = params.row.preferredFoodAlias.trim();
	const measureUnitId = params.row.preferredMeasureUnit.trim();
	if (!baseFood || !aliasText || !measureUnitId)
		invalid('Ingredient override rows must be complete.');
	if (!(await context.database.foods.get(baseFood))) invalid('The selected food does not exist.');
	const measureUnit =
		(await context.database.units.get(measureUnitId)) ??
		invalid('The selected measure unit does not exist.');
	const existing = await context.database.householdFoodDisplayPreferences
		.where('[householdId+foodId+locale]')
		.equals([params.householdId, baseFood, params.locale])
		.first();
	// A saved name stays the same row, even when its submitter left the household.
	const inUse =
		existing?.deletedAt === null
			? await context.database.foodAliases.get(existing.preferredFoodAliasId ?? '')
			: undefined;
	const keepsName = inUse && normalizedAlias(inUse.alias) === normalizedAlias(aliasText);
	if (keepsName && existing?.preferredMeasureUnitId === measureUnit.id) return;
	const usable = await usableInHousehold(context.database, params);
	const foodNames = usable(
		await context.database.foodAliases.filter((row) => row.foodId === baseFood).toArray()
	);
	const alias =
		(keepsName ? inUse : undefined) ??
		findAlias(foodNames, aliasText, params.locale) ??
		(await submitCatalogRow(context, 'foodAlias', {
			submittedByUserId: params.workosUserId,
			foodId: baseFood,
			alias: aliasText,
			pluralAlias: null,
			locale: params.locale,
			sourceDomain: null,
			defaultForLocale: false,
			defaultMeasureUnitId: null,
			defaultMeasureBaseUnitId: null
		}));
	await upsertTaxonomyRecord(context, 'householdFoodDisplayPreference', {
		id: existing?.id ?? derivedId(params.householdId, params.locale, baseFood),
		householdId: params.householdId,
		foodId: baseFood,
		locale: params.locale,
		preferredFoodAliasId: alias.id,
		preferredMeasureUnitId: measureUnit.id,
		preferredMeasureBaseUnitId: measureUnit.baseUnitId
	});
};

export const saveHouseholdDisplayOverrides = async (
	context: TaxonomyCommandContext,
	params: HouseholdTaxonomyEditorParams,
	input: SaveHouseholdDisplayOverridesInput
): Promise<void> => {
	await unitsReady(context.database);
	const shown = await loadDisplayOverrideRows(context.database, params.householdId, params.locale);
	const presetRows = [
		{ baseUnit: WEIGHT_FAMILY, preferredUnitAlias: input.preferredMassUnit.trim() },
		{ baseUnit: VOLUME_FAMILY, preferredUnitAlias: input.preferredVolumeUnit.trim() },
		{ baseUnit: TEMPERATURE_FAMILY, preferredUnitAlias: input.preferredTemperatureUnit.trim() }
	];
	if (presetRows.some((row) => !row.preferredUnitAlias)) {
		invalid('Weight, volume, and temperature units are required.');
	}
	const unitRows = input.unitOverrides.map((row) => ({
		baseUnit: row.baseUnit.trim(),
		preferredUnitAlias: row.preferredUnitAlias.trim()
	}));
	if (unitRows.some((row) => !row.baseUnit || !row.preferredUnitAlias)) {
		invalid('Unit override rows must be complete.');
	}
	const enteredFoods = input.ingredientOverrides.map((row) => ({
		baseFood: row.baseFood.trim(),
		preferredFoodAlias: row.preferredFoodAlias.trim(),
		preferredMeasureUnit: row.preferredMeasureUnit.trim()
	}));
	const ingredientRows = enteredFoods.filter(
		(row) =>
			!shown.ingredientOverrides.some(
				(saved) =>
					saved.baseFood === row.baseFood &&
					// Until a saved name is installed, the form has nothing to show for it.
					['', saved.preferredFoodAlias].includes(row.preferredFoodAlias) &&
					saved.preferredMeasureUnit === row.preferredMeasureUnit
			)
	);
	// Only a changed food needs the foods, so choosing units does not wait for them to install.
	if (ingredientRows.length > 0) await catalogReady(context.database);
	if (
		ingredientRows.some(
			(row) => !row.baseFood || !row.preferredFoodAlias || !row.preferredMeasureUnit
		)
	) {
		invalid('Ingredient override rows must be complete.');
	}
	if (unitRows.some((row) => PRESET_BASE_UNIT_IDS.has(row.baseUnit))) {
		invalid('Weight, volume, and temperature are set by their own fields.');
	}
	await Promise.all(
		unitRows.map(async (row) => {
			const baseUnit = await context.database.units.get(row.baseUnit);
			if (!baseUnit || baseUnit.id !== baseUnit.baseUnitId) {
				invalid('A unit override must reference a base unit.');
			}
		})
	);
	await Promise.all(
		ingredientRows.map(async (row) => {
			if (!(await context.database.foods.get(row.baseFood))) {
				invalid('An ingredient override must reference a known food.');
			}
			if (!(await context.database.units.get(row.preferredMeasureUnit))) {
				invalid('An ingredient override must reference a known measure unit.');
			}
		})
	);

	const shownUnits = Map.groupBy(
		[
			{ baseUnit: WEIGHT_FAMILY, preferredUnitAlias: shown.preferredMassUnit },
			{ baseUnit: VOLUME_FAMILY, preferredUnitAlias: shown.preferredVolumeUnit },
			{ baseUnit: TEMPERATURE_FAMILY, preferredUnitAlias: shown.preferredTemperatureUnit },
			...shown.unitOverrides
		],
		(row) => row.baseUnit
	);
	const enteredUnits = Map.groupBy([...presetRows, ...unitRows], (row) => row.baseUnit);
	const usable = await usableInHousehold(context.database, params);
	const names = usable(await context.database.unitAliases.toArray());
	for (const [baseUnitId, rows] of enteredUnits) {
		await saveUnitFamily(context, {
			...params,
			baseUnitId,
			names,
			entered: rows.map((row) => row.preferredUnitAlias),
			shown: (shownUnits.get(baseUnitId) ?? []).flatMap((row) => row.preferredUnitAlias ?? [])
		});
	}
	const desiredUnitIds = new Set(enteredUnits.keys());
	const obsoleteUnitRows = active(
		await context.database.householdUnitDisplayPreferences
			.where('householdId')
			.equals(params.householdId)
			.filter((row) => row.locale === params.locale)
			.toArray()
	).filter((row) => !desiredUnitIds.has(row.baseUnitId));
	for (const row of obsoleteUnitRows) {
		await deleteTaxonomyRecord(context, 'householdUnitDisplayPreference', row.id);
	}

	for (const row of ingredientRows) {
		await saveFoodDisplayOverride(context, { ...params, row });
	}
	const desiredFoodIds = new Set(enteredFoods.map((row) => row.baseFood));
	const obsoleteFoodRows = active(
		await context.database.householdFoodDisplayPreferences
			.where('householdId')
			.equals(params.householdId)
			.filter((row) => row.locale === params.locale)
			.toArray()
	).filter((row) => !desiredFoodIds.has(row.foodId));
	for (const row of obsoleteFoodRows) {
		await deleteTaxonomyRecord(context, 'householdFoodDisplayPreference', row.id);
	}
};
