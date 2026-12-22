import { Schema } from 'effect';

import { createDecodedLiveQuery } from '$lib/client/local/live-query.js';
import type { MaalDatabase } from '$lib/client/local/database.js';
import { derivedId } from '$lib/domain/contracts/derived-id.js';
import { TaxonomyInvariantError } from '$lib/domain/contracts/errors.js';
import type { FoodAlias, UnitAlias } from '$lib/domain/taxonomy/schema.js';
import { localeFallbacks, localeRank, normalizedAlias } from '$lib/taxonomy/aliases.js';

import {
	deleteTaxonomyRecord,
	submitCatalogRow,
	upsertTaxonomyRecord,
	type TaxonomyCommandContext
} from './commands.js';
import {
	loadTaxonomyOptions,
	readTaxonomySnapshot,
	usableCatalog,
	type TaxonomyOptions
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
	taxonomyOptions: TaxonomyOptions;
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
	keywords: Schema.optional(Schema.Array(Schema.String))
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
	taxonomyOptions: Schema.Struct({
		weightPresetOptions: Schema.Array(TaxonomyOptionSchema),
		volumePresetOptions: Schema.Array(TaxonomyOptionSchema),
		temperaturePresetOptions: Schema.Array(TaxonomyOptionSchema),
		baseUnitOptions: Schema.Array(TaxonomyOptionSchema),
		unitAliasOptions: Schema.Array(TaxonomyOptionSchema),
		measureUnitOptions: Schema.Array(TaxonomyOptionSchema),
		foodOptions: Schema.Array(TaxonomyOptionSchema),
		foodAliasOptions: Schema.Array(TaxonomyOptionSchema)
	})
});

export const emptyHouseholdTaxonomyEditorView = (): HouseholdTaxonomyEditorView => ({
	displayOverrideRows: { unitOverrides: [], ingredientOverrides: [] },
	taxonomyOptions: {
		weightPresetOptions: [],
		volumePresetOptions: [],
		temperaturePresetOptions: [],
		baseUnitOptions: [],
		unitAliasOptions: [],
		measureUnitOptions: [],
		foodOptions: [],
		foodAliasOptions: []
	}
});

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
		database.foodAliases.bulkGet(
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
		if (row.baseUnitId === 'grams') result.preferredMassUnit ??= alias;
		else if (row.baseUnitId === 'milliliters') result.preferredVolumeUnit ??= alias;
		else if (row.baseUnitId === 'celsius') result.preferredTemperatureUnit ??= alias;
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
	const [displayOverrideRows, taxonomyOptions] = await Promise.all([
		loadDisplayOverrideRows(database, params.householdId, params.locale),
		loadTaxonomyOptions(database, params)
	]);
	return { displayOverrideRows, taxonomyOptions };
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

/** The usable catalog alias this text names, preferring one in production over one in review. */
const findAlias = <T extends UnitAlias | FoodAlias>(
	rows: readonly T[],
	alias: string,
	locale: string
): T | undefined => {
	const localeSet = new Set(localeFallbacks(locale));
	const matches = rows.filter(
		(row) =>
			row.sourceDomain === null &&
			localeSet.has(row.locale) &&
			normalizedAlias(row.alias) === normalizedAlias(alias)
	);
	return (
		bestLocaleRow(
			matches.filter(({ status }) => status === 'in_production'),
			locale
		) ?? bestLocaleRow(matches, locale)
	);
};

const invalid = (message: string): never => {
	throw new TaxonomyInvariantError({ operation: 'save household taxonomy overrides', message });
};

/**
 * Saves the unit this household uses for a family. A name its members cannot use yet goes into
 * review. Saving a unit the household already uses changes nothing, so the others it uses stay.
 */
const saveUnitDisplayOverride = async (
	context: TaxonomyCommandContext,
	params: HouseholdTaxonomyEditorParams & { baseUnitId: string; preferredUnitAlias: string }
): Promise<void> => {
	const { database } = context;
	const { baseUnitId, householdId, locale } = params;
	const saved = await database.householdUnitDisplayPreferences
		.where('householdId')
		.equals(householdId)
		.filter((row) => row.locale === locale && row.baseUnitId === baseUnitId)
		.toArray();
	const inUse = await database.unitAliases.bulkGet(
		active(saved).map(({ preferredUnitAliasId }) => preferredUnitAliasId ?? '')
	);
	const entered = normalizedAlias(params.preferredUnitAlias);
	if (inUse.some((row) => row && normalizedAlias(row.alias) === entered)) return;

	const { unitAliases } = await usableCatalog(
		database,
		await readTaxonomySnapshot(database),
		params
	);
	const alias =
		findAlias(
			unitAliases.filter((row) => row.baseUnitId === baseUnitId),
			params.preferredUnitAlias,
			locale
		) ??
		(await submitCatalogRow(context, 'unitAlias', {
			submittedByUserId: params.workosUserId,
			unitId: baseUnitId,
			baseUnitId,
			alias: params.preferredUnitAlias,
			pluralAlias: null,
			locale,
			sourceDomain: null,
			defaultForLocale: false
		}));
	const existing = saved.find((row) => row.preferredUnitId === alias.unitId);
	await upsertTaxonomyRecord(context, 'householdUnitDisplayPreference', {
		// A household has one row per locale and unit, so two devices that pick a unit must agree on it.
		id: existing?.id ?? derivedId(householdId, locale, alias.unitId),
		householdId,
		baseUnitId,
		locale,
		preferredUnitId: alias.unitId,
		preferredUnitAliasId: alias.id
	});
	// The settings form edits one unit per family, so the one it replaces goes.
	for (const row of active(saved)) {
		if (row.id !== existing?.id) {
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
	const { foodAliases } = await usableCatalog(
		context.database,
		await readTaxonomySnapshot(context.database),
		params
	);
	const alias =
		findAlias(
			foodAliases.filter((row) => row.foodId === baseFood),
			aliasText,
			params.locale
		) ??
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
	const existing = await context.database.householdFoodDisplayPreferences
		.where('[householdId+foodId+locale]')
		.equals([params.householdId, baseFood, params.locale])
		.first();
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
	const presetRows = [
		{ baseUnit: 'grams', preferredUnitAlias: input.preferredMassUnit.trim() },
		{ baseUnit: 'milliliters', preferredUnitAlias: input.preferredVolumeUnit.trim() },
		{ baseUnit: 'celsius', preferredUnitAlias: input.preferredTemperatureUnit.trim() }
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
	const ingredientRows = input.ingredientOverrides.map((row) => ({
		baseFood: row.baseFood.trim(),
		preferredFoodAlias: row.preferredFoodAlias.trim(),
		preferredMeasureUnit: row.preferredMeasureUnit.trim()
	}));
	if (
		ingredientRows.some(
			(row) => !row.baseFood || !row.preferredFoodAlias || !row.preferredMeasureUnit
		)
	) {
		invalid('Ingredient override rows must be complete.');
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

	for (const { baseUnit, preferredUnitAlias } of [...presetRows, ...unitRows]) {
		await saveUnitDisplayOverride(context, { ...params, baseUnitId: baseUnit, preferredUnitAlias });
	}
	const desiredUnitIds = new Set([...presetRows, ...unitRows].map((row) => row.baseUnit));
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
	const desiredFoodIds = new Set(ingredientRows.map((row) => row.baseFood));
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
