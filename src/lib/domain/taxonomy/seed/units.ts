/** The units that ship with the app, and their names. Keep food names out of what this imports. */
import type { Unit, UnitAlias } from '../schema.js';
import { readNames, seedAliasId, shippedAt, starter, type ShippedUnitNames } from './shipped.js';
import { unitNames } from './unit-names.js';

/** The units and names that shipped first, before the foods. */
const shipped = /* @__PURE__ */ shippedAt('2026-08-21T00:00:00.000Z', 'reference');

type UnitRow = Pick<Unit, 'id' | 'baseUnitId' | 'toBaseFactor' | 'toBaseOffset'>;

const firstUnits = [
	{ id: 'grams', baseUnitId: 'grams', toBaseFactor: 1, toBaseOffset: 0 },
	{ id: 'kilograms', baseUnitId: 'grams', toBaseFactor: 1000, toBaseOffset: 0 },
	{ id: 'milligrams', baseUnitId: 'grams', toBaseFactor: 0.001, toBaseOffset: 0 },
	{ id: 'ounces', baseUnitId: 'grams', toBaseFactor: 28.349523125, toBaseOffset: 0 },
	{ id: 'pounds', baseUnitId: 'grams', toBaseFactor: 453.59237, toBaseOffset: 0 },
	{ id: 'milliliters', baseUnitId: 'milliliters', toBaseFactor: 1, toBaseOffset: 0 },
	{ id: 'liters', baseUnitId: 'milliliters', toBaseFactor: 1000, toBaseOffset: 0 },
	{ id: 'centiliters', baseUnitId: 'milliliters', toBaseFactor: 10, toBaseOffset: 0 },
	{ id: 'deciliters', baseUnitId: 'milliliters', toBaseFactor: 100, toBaseOffset: 0 },
	{ id: 'teaspoons', baseUnitId: 'milliliters', toBaseFactor: 4.92892159375, toBaseOffset: 0 },
	{ id: 'tablespoons', baseUnitId: 'milliliters', toBaseFactor: 14.78676478125, toBaseOffset: 0 },
	{ id: 'cups', baseUnitId: 'milliliters', toBaseFactor: 236.5882365, toBaseOffset: 0 },
	{ id: 'fluid_ounces', baseUnitId: 'milliliters', toBaseFactor: 29.5735295625, toBaseOffset: 0 },
	{ id: 'pints', baseUnitId: 'milliliters', toBaseFactor: 473.176473, toBaseOffset: 0 },
	{ id: 'quarts', baseUnitId: 'milliliters', toBaseFactor: 946.352946, toBaseOffset: 0 },
	{ id: 'gallons', baseUnitId: 'milliliters', toBaseFactor: 3785.411784, toBaseOffset: 0 },
	{ id: 'each', baseUnitId: 'each', toBaseFactor: 1, toBaseOffset: 0 },
	{ id: 'pinches', baseUnitId: 'pinches', toBaseFactor: 1, toBaseOffset: 0 },
	{ id: 'dashes', baseUnitId: 'dashes', toBaseFactor: 1, toBaseOffset: 0 },
	{ id: 'drops', baseUnitId: 'drops', toBaseFactor: 1, toBaseOffset: 0 },
	{ id: 'pieces', baseUnitId: 'pieces', toBaseFactor: 1, toBaseOffset: 0 },
	{ id: 'cloves', baseUnitId: 'cloves', toBaseFactor: 1, toBaseOffset: 0 },
	{ id: 'slices', baseUnitId: 'slices', toBaseFactor: 1, toBaseOffset: 0 },
	{ id: 'cans', baseUnitId: 'cans', toBaseFactor: 1, toBaseOffset: 0 },
	{ id: 'bunches', baseUnitId: 'bunches', toBaseFactor: 1, toBaseOffset: 0 },
	{ id: 'handfuls', baseUnitId: 'handfuls', toBaseFactor: 1, toBaseOffset: 0 },
	{ id: 'sprigs', baseUnitId: 'sprigs', toBaseFactor: 1, toBaseOffset: 0 },
	{ id: 'stalks', baseUnitId: 'stalks', toBaseFactor: 1, toBaseOffset: 0 },
	{ id: 'leaves', baseUnitId: 'leaves', toBaseFactor: 1, toBaseOffset: 0 },
	{ id: 'heads', baseUnitId: 'heads', toBaseFactor: 1, toBaseOffset: 0 },
	{ id: 'bulbs', baseUnitId: 'bulbs', toBaseFactor: 1, toBaseOffset: 0 },
	{ id: 'jars', baseUnitId: 'jars', toBaseFactor: 1, toBaseOffset: 0 },
	{ id: 'bottles', baseUnitId: 'bottles', toBaseFactor: 1, toBaseOffset: 0 },
	{ id: 'packages', baseUnitId: 'packages', toBaseFactor: 1, toBaseOffset: 0 },
	{ id: 'packets', baseUnitId: 'packets', toBaseFactor: 1, toBaseOffset: 0 },
	{ id: 'seconds', baseUnitId: 'minutes', toBaseFactor: 0.0166666666666667, toBaseOffset: 0 },
	{ id: 'minutes', baseUnitId: 'minutes', toBaseFactor: 1, toBaseOffset: 0 },
	{ id: 'hours', baseUnitId: 'minutes', toBaseFactor: 60, toBaseOffset: 0 },
	{ id: 'celsius', baseUnitId: 'celsius', toBaseFactor: 1, toBaseOffset: 0 },
	{
		id: 'fahrenheit',
		baseUnitId: 'celsius',
		toBaseFactor: 0.555555555555556,
		toBaseOffset: -17.7777777777778
	}
] as const satisfies readonly UnitRow[];

/**
 * Local sizes, and units that came with the starter foods. A Dutch "ons" is 100 g and a German
 * "Pfund" 500 g. `unit-names.ts` says where a plain "cup", "pint" or "tablespoon" means one of these.
 */
const starterUnits = [
	{ id: 'metric_cups', baseUnitId: 'milliliters', toBaseFactor: 250, toBaseOffset: 0 },
	{ id: 'australian_tablespoons', baseUnitId: 'milliliters', toBaseFactor: 20, toBaseOffset: 0 },
	{ id: 'dessertspoons', baseUnitId: 'milliliters', toBaseFactor: 10, toBaseOffset: 0 },
	{ id: 'uk_fluid_ounces', baseUnitId: 'milliliters', toBaseFactor: 28.4130625, toBaseOffset: 0 },
	{ id: 'uk_pints', baseUnitId: 'milliliters', toBaseFactor: 568.26125, toBaseOffset: 0 },
	{ id: 'hectograms', baseUnitId: 'grams', toBaseFactor: 100, toBaseOffset: 0 },
	{ id: 'metric_pounds', baseUnitId: 'grams', toBaseFactor: 500, toBaseOffset: 0 },
	{ id: 'sticks', baseUnitId: 'sticks', toBaseFactor: 1, toBaseOffset: 0 },
	{ id: 'glasses', baseUnitId: 'glasses', toBaseFactor: 1, toBaseOffset: 0 },
	{ id: 'cubes', baseUnitId: 'cubes', toBaseFactor: 1, toBaseOffset: 0 },
	{ id: 'blocks', baseUnitId: 'blocks', toBaseFactor: 1, toBaseOffset: 0 }
] as const satisfies readonly UnitRow[];

export type UnitId = (typeof firstUnits | typeof starterUnits)[number]['id'];

const buildUnits = (): readonly Unit[] => [
	...firstUnits.map((unit) => ({ ...shipped, ...unit })),
	...starterUnits.map((unit) => ({
		...shippedAt('2026-12-25T00:00:00.000Z', 'reference'),
		...unit
	}))
];

export const baseUnitIdOf = (unitId: string): string =>
	(firstUnits.find(({ id }) => id === unitId) ?? starterUnits.find(({ id }) => id === unitId))
		?.baseUnitId ?? unitId;

type AliasSeedGroup = readonly [
	unitId: string,
	locale: string,
	aliases: readonly string[],
	defaultAlias?: string
];

const aliasGroups: readonly AliasSeedGroup[] = [
	['grams', 'en-US', ['g', 'gram', 'grams'], 'g'],
	['kilograms', 'en-US', ['kg', 'kilogram', 'kilograms']],
	['milligrams', 'en-US', ['mg', 'milligram', 'milligrams']],
	['ounces', 'en-US', ['oz', 'oz.', 'ounce', 'ounces']],
	['pounds', 'en-US', ['lb', 'lbs', '#', 'pound', 'pounds']],
	['milliliters', 'en-US', ['ml', 'milliliter', 'milliliters'], 'ml'],
	['liters', 'en-US', ['l', 'liter', 'liters', 'litre', 'litres']],
	['centiliters', 'en-US', ['cl', 'cL', 'centiliter', 'centiliters']],
	['deciliters', 'en-US', ['dl', 'dL', 'deciliter', 'deciliters']],
	['teaspoons', 'en-US', ['tsp', 'tsp.', 't', 't.', 'teaspoon', 'teaspoons']],
	[
		'tablespoons',
		'en-US',
		['tbsp', 'tbsp.', 'T', 'T.', 'tbl', 'tbls', 'tblsp', 'tablespoon', 'tablespoons']
	],
	['cups', 'en-US', ['cup', 'cups', 'c']],
	['fluid_ounces', 'en-US', ['fl oz', 'fl. oz.', 'fl oz.', 'floz', 'fluid ounce', 'fluid ounces']],
	['pints', 'en-US', ['pt', 'pint', 'pints']],
	['quarts', 'en-US', ['qt', 'quart', 'quarts']],
	['gallons', 'en-US', ['gal', 'gallon', 'gallons']],
	['each', 'en-US', ['each', 'ea', 'count'], 'each'],
	['pinches', 'en-US', ['pinch', 'pinches'], 'pinch'],
	['dashes', 'en-US', ['dash', 'dashes'], 'dash'],
	['drops', 'en-US', ['drop', 'drops'], 'drop'],
	['pieces', 'en-US', ['piece', 'pieces'], 'piece'],
	['cloves', 'en-US', ['clove', 'cloves'], 'clove'],
	['slices', 'en-US', ['slice', 'slices'], 'slice'],
	['cans', 'en-US', ['can', 'cans'], 'can'],
	['bunches', 'en-US', ['bunch', 'bunches'], 'bunch'],
	['handfuls', 'en-US', ['handful', 'handfuls'], 'handful'],
	['sprigs', 'en-US', ['sprig', 'sprigs'], 'sprig'],
	['stalks', 'en-US', ['stalk', 'stalks'], 'stalk'],
	['leaves', 'en-US', ['leaf', 'leaves'], 'leaf'],
	['heads', 'en-US', ['head', 'heads'], 'head'],
	['bulbs', 'en-US', ['bulb', 'bulbs'], 'bulb'],
	['jars', 'en-US', ['jar', 'jars'], 'jar'],
	['bottles', 'en-US', ['bottle', 'bottles'], 'bottle'],
	['packages', 'en-US', ['package', 'packages', 'pkg'], 'package'],
	['packets', 'en-US', ['packet', 'packets'], 'packet'],
	['minutes', 'en-US', ['min', 'minute', 'minutes'], 'min'],
	['seconds', 'en-US', ['s', 'sec', 'second', 'seconds']],
	['hours', 'en-US', ['h', 'hr', 'hour', 'hours']],
	['celsius', 'en-US', ['°C', 'celsius', 'C'], '°C'],
	['fahrenheit', 'en-US', ['°F', 'fahrenheit', 'F']],
	['grams', 'nl-NL', ['g', 'gram', 'gr']],
	['kilograms', 'nl-NL', ['kg', 'kilo', 'kilogram']],
	['milliliters', 'nl-NL', ['ml', 'milliliter']],
	['liters', 'nl-NL', ['l', 'liter', 'ltr']],
	['centiliters', 'nl-NL', ['cl']],
	['deciliters', 'nl-NL', ['dl', 'deciliter', 'deciliters']],
	['teaspoons', 'nl-NL', ['tl', 'theelepel', 'theelepels']],
	['tablespoons', 'nl-NL', ['el', 'eetlepel', 'eetlepels']],
	['pinches', 'nl-NL', ['snuf', 'snufje', 'snufjes']],
	['dashes', 'nl-NL', ['scheut', 'scheutje']],
	['pieces', 'nl-NL', ['stuk', 'stuks']],
	['slices', 'nl-NL', ['plak', 'plakken']],
	['cloves', 'nl-NL', ['teen', 'teentje', 'tenen', 'teentjes']],
	['cans', 'nl-NL', ['blik', 'blikken']],
	['bunches', 'nl-NL', ['bos', 'bosje']],
	['handfuls', 'nl-NL', ['handje', 'handjes']],
	['sprigs', 'nl-NL', ['takje', 'takjes']],
	['stalks', 'nl-NL', ['stengel', 'stengels']],
	['leaves', 'nl-NL', ['blaadje', 'blaadjes']],
	['heads', 'nl-NL', ['bol', 'bollen']],
	['bulbs', 'nl-NL', ['bol', 'bollen']],
	['jars', 'nl-NL', ['pot', 'potje', 'potten']],
	['bottles', 'nl-NL', ['fles', 'flessen']],
	['packages', 'nl-NL', ['pak', 'pakken']],
	['packets', 'nl-NL', ['zak', 'zakje', 'zakjes']]
];

const pluralByAlias: Readonly<Record<string, string>> = {
	gram: 'grams',
	kilogram: 'kilograms',
	milliliter: 'milliliters',
	liter: 'liters',
	ounce: 'ounces',
	pound: 'pounds',
	teaspoon: 'teaspoons',
	tablespoon: 'tablespoons',
	cup: 'cups',
	piece: 'pieces',
	clove: 'cloves',
	slice: 'slices',
	can: 'cans',
	bunch: 'bunches',
	handful: 'handfuls',
	sprig: 'sprigs',
	stalk: 'stalks',
	leaf: 'leaves',
	head: 'heads',
	bulb: 'bulbs',
	jar: 'jars',
	bottle: 'bottles',
	package: 'packages',
	packet: 'packets',
	theelepel: 'theelepels',
	eetlepel: 'eetlepels',
	teen: 'tenen',
	teentje: 'teentjes',
	stuk: 'stuks',
	plak: 'plakken',
	bos: 'bossen',
	bosje: 'bosjes',
	snuf: 'snuffen',
	snufje: 'snufjes',
	scheut: 'scheuten',
	scheutje: 'scheutjes',
	takje: 'takjes',
	stengel: 'stengels',
	blaadje: 'blaadjes',
	bol: 'bollen',
	pot: 'potten',
	potje: 'potjes',
	fles: 'flessen',
	pak: 'pakken',
	zak: 'zakken',
	zakje: 'zakjes'
};

const buildFirstUnitAliases = (): readonly UnitAlias[] =>
	aliasGroups.flatMap(([unitId, locale, aliases, defaultAlias]) =>
		aliases.map((alias, index) => ({
			...shipped,
			id: seedAliasId('unit', locale, unitId, index),
			unitId,
			baseUnitId: baseUnitIdOf(unitId),
			alias,
			pluralAlias: pluralByAlias[alias] ?? null,
			locale,
			sourceDomain: null,
			defaultForLocale: alias === defaultAlias
		}))
	);

/** A unit family has one default name per locale: the first name of its base unit. */
const buildStarterUnitAliases = (): readonly UnitAlias[] =>
	Object.entries(unitNames()).flatMap(([locale, units]) =>
		Object.entries(units).flatMap(([unitId, names]) =>
			readNames(names).map((name, index) => ({
				...starter,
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

const buildUnitAliases = (): readonly UnitAlias[] => [
	...buildFirstUnitAliases(),
	...buildStarterUnitAliases()
];

export const GLOBAL_UNIT_SEED = /* @__PURE__ */ buildUnits();
export const GLOBAL_UNIT_ALIAS_SEED = /* @__PURE__ */ buildUnitAliases();

/** The unit names as a device stores them. By ID, because the first match of a name counts. */
export const buildUnitNames = (): readonly ShippedUnitNames[] =>
	[
		...Map.groupBy(
			GLOBAL_UNIT_ALIAS_SEED.toSorted((left, right) => (left.id < right.id ? -1 : 1)),
			({ locale }) => locale.split('-')[0]!
		)
	].map(([language, rows]) => ({ language, rows }));
