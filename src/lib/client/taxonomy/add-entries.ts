/** Adds a food, a unit, or a name for one, from wherever someone types a word the catalog lacks. */
import { uuidv7 } from 'uuidv7';

import { householdAccessTables } from '$lib/client/local/commands.js';
import { TaxonomyInvariantError } from '$lib/domain/contracts/errors.js';

import { submitCatalogRow, type TaxonomyCommandContext } from './commands.js';

interface NewEntry {
	readonly name: string;
	readonly locale: string;
	readonly submittedByUserId: string;
	/** The household that keeps the entry to itself, or null to share it. */
	readonly keptBy: string | null;
}

/** Adds a food and its first name together, and returns the food's ID. */
export const addFood = (
	context: TaxonomyCommandContext,
	{ name, locale, ...owner }: NewEntry
): Promise<string> => {
	const { units, unitAliases, foods, foodAliases, outbox } = context.database;
	const access = householdAccessTables(context.database);
	const tables = [units, unitAliases, foods, foodAliases, outbox, ...access];
	return context.database.transaction('rw', tables, async () => {
		const noMeasure = { defaultMeasureUnitId: null, defaultMeasureBaseUnitId: null };
		const food = await submitCatalogRow(context, 'food', {
			...owner,
			...noMeasure,
			mergedIntoId: null
		});
		await submitCatalogRow(context, 'foodAlias', {
			...owner,
			...noMeasure,
			foodId: food.id,
			alias: name,
			pluralAlias: null,
			locale,
			sourceDomain: null,
			defaultForLocale: true
		});
		return food.id;
	});
};

/** How much one of a new unit is: 1 mug is 300 milliliters. */
export interface UnitSize {
	readonly quantity: number;
	readonly unitId: string;
}

/**
 * Adds a unit and its first name together, and returns the unit's ID. Without a size it is a family
 * of its own, so it never converts. It leaves the foods alone, so it is quick while they install.
 */
export const addUnit = (
	context: TaxonomyCommandContext,
	{ name, locale, size, ...owner }: NewEntry & { readonly size: UnitSize | null }
): Promise<string> => {
	const { units, unitAliases, outbox } = context.database;
	const tables = [units, unitAliases, outbox, ...householdAccessTables(context.database)];
	return context.database.transaction('rw', tables, async () => {
		const id = uuidv7();
		const measure = size === null ? undefined : await context.database.units.get(size.unitId);
		if (size !== null && !measure) {
			throw new TaxonomyInvariantError({
				operation: 'add unit',
				message: 'The unit that gives the size does not exist.'
			});
		}
		const baseUnitId = measure?.baseUnitId ?? id;
		await submitCatalogRow(context, 'unit', {
			...owner,
			id,
			baseUnitId,
			toBaseFactor: size && measure ? size.quantity * measure.toBaseFactor : 1,
			toBaseOffset: 0
		});
		await submitCatalogRow(context, 'unitAlias', {
			...owner,
			unitId: id,
			baseUnitId,
			alias: name,
			pluralAlias: null,
			locale,
			sourceDomain: null,
			// A family has one default name per language, and this family may have one already.
			defaultForLocale: baseUnitId === id
		});
		return id;
	});
};

/** Adds another name for a food or unit. */
export const addName = async (
	context: TaxonomyCommandContext,
	{
		name,
		target,
		...entry
	}: NewEntry & { readonly target: { readonly kind: 'food' | 'unit'; readonly id: string } }
): Promise<void> => {
	const alias = {
		...entry,
		alias: name,
		pluralAlias: null,
		sourceDomain: null,
		defaultForLocale: false
	};
	if (target.kind === 'food') {
		await submitCatalogRow(context, 'foodAlias', {
			...alias,
			foodId: target.id,
			defaultMeasureUnitId: null,
			defaultMeasureBaseUnitId: null
		});
		return;
	}
	const unit = await context.database.units.get(target.id);
	if (!unit) {
		throw new TaxonomyInvariantError({
			operation: 'add name',
			message: 'The unit to name does not exist.'
		});
	}
	await submitCatalogRow(context, 'unitAlias', {
		...alias,
		unitId: unit.id,
		baseUnitId: unit.baseUnitId
	});
};
