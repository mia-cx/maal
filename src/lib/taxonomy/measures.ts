/**
 * Converts amounts to the units someone cooks with, and writes them the way a cook would.
 *
 * Every unit, name and food weight comes from the catalog tables through `MeasurePreferences`. What a
 * unit is like follows from its size: factors of ten (g, kg, ml, dl, l) are read off a scale and get
 * decimals; other weights and volumes (oz, tsp, cup) are measured out and get fractions.
 */
import { fromBaseQuantity, toBaseQuantity } from '$lib/domain/taxonomy/conversion.js';
import {
	COUNT_FAMILIES,
	COUNT_UNIT_ID,
	CUSTOMARY_UNITS,
	METRIC_UNITS,
	VOLUME_FAMILY,
	WEIGHT_FAMILY
} from '$lib/domain/taxonomy/regional-units.js';

import type { FoodMeasures, MeasurePreferences, UnitConversion } from './preferences.js';
import type { Amount } from './reading.js';

export interface Measure extends Amount {
	/** Null for something that is simply counted, such as "2 onions". */
	readonly unitId: string | null;
}

/** Volumes from here up have measuring cups in fractions; smaller ones are spoons. */
const SMALLEST_CUP_ML = 100;
const SMALLEST_TABLESPOON_ML = 10;
/** Weights from here up (pounds) start at 1; smaller ones (ounces) start at a quarter. */
const SMALLEST_POUND_GRAMS = 100;

/** Cups differ by this much between countries (237 or 250 ml), so rounding may too. */
const VOLUME_TOLERANCE = 0.06;
const WEIGHT_TOLERANCE = 0.03;
const DECIMAL_TOLERANCE = 0.02;
/** Past this, a unit cannot say the amount: 10 g is no number of ounces a cook would write. */
const LARGEST_ERROR = 0.1;
const decimalSteps = [100, 50, 25, 10, 5, 1, 0.5, 0.25, 0.1, 0.05, 0.01];

const halves = [1 / 2];
const quarters = [1 / 4, 1 / 2, 3 / 4];
const quartersAndThirds = [1 / 4, 1 / 3, 1 / 2, 2 / 3, 3 / 4];
const eighths = [1 / 8, 3 / 8, 5 / 8, 7 / 8];

const isVolume = (unit: UnitConversion): boolean => unit.baseUnitId === VOLUME_FAMILY;
const isWeight = (unit: UnitConversion): boolean => unit.baseUnitId === WEIGHT_FAMILY;

/** Whether the unit is a weight or a volume, rather than pieces, cans or cloves. */
export const isScaled = (unit: UnitConversion): boolean => isVolume(unit) || isWeight(unit);

const isDecimal = (unit: UnitConversion): boolean => {
	const power = Math.log10(unit.toBaseFactor);
	return isScaled(unit) && Math.abs(power - Math.round(power)) < 1e-9;
};
const isCup = (unit: UnitConversion): boolean =>
	isVolume(unit) && !isDecimal(unit) && unit.toBaseFactor >= SMALLEST_CUP_ML;
const isSpoon = (unit: UnitConversion): boolean =>
	isVolume(unit) && !isDecimal(unit) && unit.toBaseFactor < SMALLEST_CUP_ML;

const nearest = (quantity: number, parts: readonly number[]): number => {
	const whole = Math.floor(quantity);
	return [0, ...parts, 1]
		.map((part) => whole + part)
		.reduce((best, value) =>
			Math.abs(value - quantity) < Math.abs(best - quantity) ? value : best
		);
};

const isWithin = (value: number, quantity: number, tolerance: number): boolean =>
	Math.abs(value - quantity) <= quantity * tolerance + 1e-9;

/** The roundest number close enough to `quantity`: 236.6 becomes 240, and 28.35 becomes 28. */
const roundDecimal = (quantity: number): number => {
	const whole = Math.round(quantity);
	if (Math.abs(quantity - whole) < 1e-6) return whole;
	const step = decimalSteps.find((size) =>
		isWithin(Math.round(quantity / size) * size, quantity, DECIMAL_TOLERANCE)
	);
	return step ? Number((Math.round(quantity / step) * step).toFixed(2)) : quantity;
};

const roundCount = (quantity: number): number =>
	quantity < 1 / 8
		? quantity
		: nearest(quantity, quantity < 1 ? [...quartersAndThirds, ...eighths] : quartersAndThirds);

interface Written {
	readonly value: number;
	/** Whether the written number is close enough to the exact one. */
	readonly close: boolean;
}

/** `quantity` as a cook writes it in `unit`, or null when the unit is too big for it. */
const write = (quantity: number, unit: UnitConversion): Written | null => {
	if (isDecimal(unit)) {
		const value = roundDecimal(quantity);
		return value >= 1 ? { value, close: true } : null;
	}
	if (!isScaled(unit)) return { value: roundCount(quantity), close: true };

	const size = unit.toBaseFactor;
	const written = (least: number, parts: readonly number[], tolerance: number) => {
		const value = nearest(quantity, parts);
		return value >= least && isWithin(value, quantity, LARGEST_ERROR)
			? { value, close: isWithin(value, quantity, tolerance) }
			: null;
	};
	if (isWeight(unit)) {
		if (size >= SMALLEST_POUND_GRAMS) return written(1, quarters, WEIGHT_TOLERANCE);
		return written(1 / 4, quantity < 10 ? quarters : halves, WEIGHT_TOLERANCE);
	}
	if (size < SMALLEST_TABLESPOON_ML) {
		return written(1 / 8, quantity < 1 ? [1 / 8, ...quarters] : quarters, VOLUME_TOLERANCE);
	}
	if (size < SMALLEST_CUP_ML) return written(1, halves, VOLUME_TOLERANCE);
	const cups = written(1 / 4, quartersAndThirds, VOLUME_TOLERANCE);
	// Below ¾ cup, spoons say it better than an eighth does.
	return cups?.close || quantity < 3 / 4
		? cups
		: written(1 / 4, [...quartersAndThirds, ...eighths], VOLUME_TOLERANCE);
};

const mapAmount = ({ quantity, quantityMax }: Amount, change: (value: number) => number) => ({
	quantity: change(quantity),
	quantityMax: quantityMax === null ? null : change(quantityMax)
});

/** A range whose ends round to the same number is one amount. */
const joinEnds = (quantity: number, quantityMax: number | null): Amount => ({
	quantity,
	quantityMax: quantityMax !== null && quantityMax > quantity ? quantityMax : null
});

interface Candidate extends Measure {
	readonly unitId: string;
	readonly unit: UnitConversion;
	readonly close: boolean;
}

const least = <T>(rows: readonly T[], size: (row: T) => number): T | undefined =>
	rows.reduce<T | undefined>(
		(best, row) => (best === undefined || size(row) < size(best) ? row : best),
		undefined
	);

/** A number between 1 and 4 reads best, then a fraction of a cup, then grams or millilitres. */
const readsBest = (candidates: readonly Candidate[]): Candidate | undefined =>
	least(
		candidates.filter(({ quantity }) => quantity >= 1 && quantity < 4),
		({ quantity }) => quantity
	) ??
	least(
		candidates.filter(({ quantity }) => quantity < 1),
		({ quantity }) => -quantity
	) ??
	least(
		candidates.filter(({ unit }) => isDecimal(unit)),
		({ quantity }) => quantity
	);

/** Picks the unit from `unitIds` that `amount`, in base units, reads best in. */
const choose = (
	amount: Amount,
	unitIds: readonly string[],
	units: MeasurePreferences['units'],
	sourceUnitId: string | null
): Measure | null => {
	const candidates = unitIds.flatMap((unitId): Candidate[] => {
		const unit = units[unitId];
		if (!unit) return [];
		const exact = mapAmount(amount, (value) => fromBaseQuantity(value, unit));
		const from = write(exact.quantity, unit);
		const to = exact.quantityMax === null ? null : write(exact.quantityMax, unit);
		if (!from || (exact.quantityMax !== null && !to)) return [];
		return [
			{
				...joinEnds(from.value, to?.value ?? null),
				unitId,
				unit,
				close: from.close && (to?.close ?? true)
			}
		];
	});
	const source = units[sourceUnitId ?? ''];
	const alike = source
		? candidates.filter(({ unit }) => isDecimal(unit) === isDecimal(source))
		: [];
	// Someone who uses the recipe's unit keeps reading cups as cups and grams as grams.
	const allowed = sourceUnitId !== null && unitIds.includes(sourceUnitId) ? alike : candidates;
	const close = allowed.filter((candidate) => candidate.close);
	const best =
		readsBest(alike.filter((candidate) => candidate.close)) ??
		readsBest(close) ??
		least(close, ({ quantity }) => quantity) ??
		least(allowed, ({ unit }) => unit.toBaseFactor);
	return best
		? { quantity: best.quantity, quantityMax: best.quantityMax, unitId: best.unitId }
		: null;
};

/**
 * The units someone reads `family` in, best list first. Settings have room for one unit per family,
 * so one chosen unit brings the units it is used with: grams with kilograms, and the region's spoons
 * for an amount that is already in spoons. Several chosen units are taken as the complete list.
 */
const unitLists = (
	{ unitChoices, regionalUnits, units }: MeasurePreferences,
	family: string,
	source?: UnitConversion
): (readonly string[])[] => {
	const regional = regionalUnits[family] ?? [];
	const chosen = unitChoices[family]?.unitIds ?? [];
	const only = units[chosen[0] ?? ''];
	if (!only) return [regional];
	if (chosen.length > 1) return [chosen, regional];
	const othersLike = (unitIds: readonly string[], matches: (unit: UnitConversion) => boolean) =>
		unitIds.filter((unitId) => {
			const unit = units[unitId];
			return unit !== undefined && !chosen.includes(unitId) && matches(unit);
		});
	const sameSystem = (unit: UnitConversion) => isDecimal(unit) === isDecimal(only);
	const regionalCompanions = othersLike(regional, sameSystem);
	const companions =
		regionalCompanions.length > 0
			? regionalCompanions
			: othersLike((isDecimal(only) ? METRIC_UNITS : CUSTOMARY_UNITS)[family] ?? [], sameSystem);
	const spoons =
		source && isSpoon(source)
			? othersLike(regional, (unit) => isSpoon(unit) && !sameSystem(unit))
			: [];
	return [[...chosen, ...companions, ...spoons], regional];
};

const choiceRank = ({ unitChoices }: MeasurePreferences, family: string): number => {
	const chosenBy = unitChoices[family]?.chosenBy;
	return chosenBy === 'person' ? 0 : chosenBy === 'household' ? 1 : 2;
};

const usesCups = (preferences: MeasurePreferences): boolean =>
	(unitLists(preferences, VOLUME_FAMILY)[0] ?? []).some((unitId) => {
		const unit = preferences.units[unitId];
		return unit !== undefined && isCup(unit);
	});

/** Whether someone would rather weigh dry food than scoop it, given what they chose. */
const prefersWeighing = (preferences: MeasurePreferences): boolean =>
	!usesCups(preferences) ||
	choiceRank(preferences, WEIGHT_FAMILY) < choiceRank(preferences, VOLUME_FAMILY);

/** Whether an amount in this unit is already in a unit the person uses. */
export const usesUnit = (unitId: string | null, preferences: MeasurePreferences): boolean => {
	const unit = preferences.units[unitId ?? ''];
	if (!unit || unitId === null) return false;
	if (!isScaled(unit)) return true;
	return (
		(unitLists(preferences, unit.baseUnitId, unit)[0] ?? []).includes(unitId) &&
		!(isCup(unit) && prefersWeighing(preferences))
	);
};

/** Grams in one base unit of `family` for this food, from the weight nearest in size to `size`. */
const gramsPerBase = (
	food: FoodMeasures,
	family: string,
	size: number,
	units: MeasurePreferences['units']
): number | null => {
	if (family === WEIGHT_FAMILY) return 1;
	// "Each" and "piece" both mean one of the food.
	const families = COUNT_FAMILIES.includes(family) ? COUNT_FAMILIES : [family];
	const rows = food.weights.flatMap(({ unitId, grams }) => {
		const unit = units[unitId];
		return unit && families.includes(unit.baseUnitId) ? [{ grams, factor: unit.toBaseFactor }] : [];
	});
	const row = least(rows, ({ factor }) => Math.abs(Math.log(factor / size)));
	return row ? row.grams / row.factor : null;
};

/** `measure` in the base unit of `target`'s family, or null when the food has no weight for it. */
const toFamilyOf = (
	measure: Measure,
	target: UnitConversion,
	food: FoodMeasures | undefined,
	units: MeasurePreferences['units']
): Amount | null => {
	const source = units[measure.unitId ?? COUNT_UNIT_ID];
	if (!source) return null;
	const base = mapAmount(measure, (value) => toBaseQuantity(value, source));
	if (source.baseUnitId === target.baseUnitId) return base;
	if (!food) return null;
	const from = gramsPerBase(food, source.baseUnitId, source.toBaseFactor, units);
	const to = gramsPerBase(food, target.baseUnitId, target.toBaseFactor, units);
	return from === null || to === null ? null : mapAmount(base, (value) => (value * from) / to);
};

/** `quantity` of one base unit in another, or null when the food has no weight that links them. */
export const convertAmount = (
	quantity: number,
	from: string,
	to: string,
	food: FoodMeasures | undefined,
	units: MeasurePreferences['units']
): number | null => {
	const target = units[to];
	const converted =
		target && toFamilyOf({ quantity, quantityMax: null, unitId: from }, target, food, units);
	return converted?.quantity ?? null;
};

/** The family to move a food's amount to when its unit is not one the person uses. */
const familyFor = (
	source: UnitConversion,
	food: FoodMeasures,
	preferences: MeasurePreferences
): string | null => {
	const usual = preferences.units[food.defaultUnitId ?? ''];
	// A food the catalog measures in millilitres is a liquid, and nobody weighs a cup of milk.
	const pours = usual !== undefined && isVolume(usual) && isDecimal(usual);
	if (isVolume(source) && !isSpoon(source) && !pours && prefersWeighing(preferences)) {
		return WEIGHT_FAMILY;
	}
	const scoops = usual !== undefined && isVolume(usual) && !isDecimal(usual);
	return isWeight(source) && scoops && !prefersWeighing(preferences) ? VOLUME_FAMILY : null;
};

/** `measure` times `scale`, in the unit this person reads it in. */
export const convertMeasure = (
	measure: Measure,
	preferences: MeasurePreferences,
	{
		scale = 1,
		foodId = null,
		isTotal = false
	}: {
		scale?: number;
		foodId?: string | null;
		/** No recipe wrote this amount, so 1250 g may become 1.25 kg. */
		isTotal?: boolean;
	} = {}
): Measure => {
	const { units } = preferences;
	const source = units[measure.unitId ?? ''];
	const food = preferences.foods[foodId ?? ''];
	const scaled: Measure = {
		...mapAmount(measure, (value) => value * scale),
		unitId: measure.unitId
	};
	const inFamily = (family: string, first: readonly (readonly string[])[] = []): Measure | null => {
		for (const unitIds of [...first, ...unitLists(preferences, family, source)]) {
			const target = units[unitIds[0] ?? ''];
			const amount = target && toFamilyOf(scaled, target, food, units);
			const shown = amount && choose(amount, unitIds, units, measure.unitId);
			if (shown) return shown;
		}
		return null;
	};

	const preferred = food?.preferredUnitId ?? null;
	const preferredUnit = units[preferred ?? ''];
	if (preferred !== null && preferredUnit && preferred !== measure.unitId) {
		const shown = inFamily(preferredUnit.baseUnitId, [[preferred]]);
		if (shown) return shown;
	}
	if (!source) {
		if (scale === 1) return measure;
		const { quantity, quantityMax } = mapAmount(scaled, roundCount);
		return { ...joinEnds(quantity, quantityMax), unitId: measure.unitId };
	}

	const family = food && preferred !== measure.unitId ? familyFor(source, food, preferences) : null;
	const listed = unitLists(preferences, source.baseUnitId, source)[0] ?? [];
	const keeps =
		measure.unitId === preferred ||
		!isScaled(source) ||
		(listed.includes(measure.unitId ?? '') && !(isCup(source) && family !== null));
	// What someone already reads in their own unit stays exactly as the recipe has it.
	if (keeps && scale === 1 && !isTotal) return measure;
	const own = measure.unitId === null ? [] : [[measure.unitId]];
	return (
		(!keeps && family !== null ? inFamily(family) : null) ??
		(isScaled(source) && measure.unitId !== preferred ? inFamily(source.baseUnitId) : null) ??
		inFamily(source.baseUnitId, own) ??
		scaled
	);
};

const glyphs: readonly (readonly [number, string])[] = [
	[1 / 8, '⅛'],
	[1 / 6, '⅙'],
	[1 / 5, '⅕'],
	[1 / 4, '¼'],
	[1 / 3, '⅓'],
	[3 / 8, '⅜'],
	[2 / 5, '⅖'],
	[1 / 2, '½'],
	[3 / 5, '⅗'],
	[5 / 8, '⅝'],
	[2 / 3, '⅔'],
	[3 / 4, '¾'],
	[4 / 5, '⅘'],
	[5 / 6, '⅚'],
	[7 / 8, '⅞']
];

/** Making one takes far longer than using it, and a grocery list shows hundreds of amounts. */
const numberFormats = new Map<string, Intl.NumberFormat>();

const formatDecimal = (value: number, locale: string): string => {
	const known =
		numberFormats.get(locale) ??
		new Intl.NumberFormat(locale, { maximumFractionDigits: 3, useGrouping: false });
	numberFormats.set(locale, known);
	return known.format(value);
};

const formatFraction = (value: number, locale: string): string => {
	const whole = Math.floor(value + 1e-6);
	const part = value - whole;
	if (part < 0.005 && whole > 0) return formatDecimal(whole, locale);
	const glyph = least(glyphs, ([size]) => Math.abs(size - part))!;
	if (Math.abs(glyph[0] - part) < 0.005) return `${whole || ''}${glyph[1]}`;
	if (value <= 0 || value > 1 / 8) return formatDecimal(value, locale);
	// Below ⅛, "1/16" and "1/12" are amounts a cook knows; "1/11" is not.
	const exact = 1 / value;
	const parts =
		Math.abs(exact - Math.round(exact)) < 0.01
			? Math.round(exact)
			: least([12, 16, 24, 32], (size) => Math.abs(size - exact));
	return `1/${parts}`;
};

/** Writes an amount in the person's number format: "1½", "2–3", "1,5". */
export const formatAmount = (
	{ quantity, quantityMax }: Amount,
	locale: string,
	unit?: UnitConversion
): string => {
	const format = unit && isDecimal(unit) ? formatDecimal : formatFraction;
	return [quantity, quantityMax]
		.flatMap((value) => (value === null ? [] : format(value, locale)))
		.join('–');
};

/** What this person calls the unit of `measure`, singular or plural to match it. */
const labelFor = (measure: Measure, preferences: MeasurePreferences): string | null => {
	const label = preferences.unitLabels[measure.unitId ?? ''];
	// "2 each onions" is just "2 onions", unless someone gave the unit a name.
	if (!label || (measure.unitId === COUNT_UNIT_ID && !label.chosen)) return null;
	const most = measure.quantityMax ?? measure.quantity;
	const singular = most <= 1 || new Intl.PluralRules(label.locale).select(most) === 'one';
	return singular ? label.one : label.other;
};

export const formatMeasure = (measure: Measure, preferences: MeasurePreferences): string =>
	[
		formatAmount(measure, preferences.locale, preferences.units[measure.unitId ?? '']),
		labelFor(measure, preferences)
	]
		.filter(Boolean)
		.join(' ');

/** The roundest number that is not less than `quantity`. Nobody buys 6.5 cloves or 473 g. */
const roundUp = (quantity: number, unit: UnitConversion | undefined): number => {
	const up = (step: number) => Number((Math.ceil(quantity / step - 1e-6) * step).toFixed(2));
	if (!unit || !isScaled(unit)) return up(1);
	if (!isDecimal(unit)) return up(1 / 4);
	return up(
		decimalSteps.find((step) => isWithin(up(step), quantity, DECIMAL_TOLERANCE)) ??
			decimalSteps.at(-1)!
	);
};

/** What to buy of an exact total: in a unit this person reads, and never less than the total. */
export const measureToBuy = (
	measure: Measure,
	preferences: MeasurePreferences,
	foodId: string | null
): Measure => {
	const { units, foods } = preferences;
	const { unitId } = convertMeasure(measure, preferences, { foodId, isTotal: true });
	const unit = units[unitId ?? ''];
	const exact = unit && toFamilyOf(measure, unit, foods[foodId ?? ''], units);
	return {
		quantity: roundUp(exact ? fromBaseQuantity(exact.quantity, unit) : measure.quantity, unit),
		quantityMax: null,
		unitId
	};
};
