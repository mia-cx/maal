/** Finds temperatures in instruction text and shows them in the reader's unit. */
import { fromBaseQuantity, toBaseQuantity } from '$lib/domain/taxonomy/conversion.js';
import { TEMPERATURE_FAMILY } from '$lib/domain/taxonomy/regional-units.js';
import { normalizedAlias } from '$lib/taxonomy/aliases.js';
import type { MeasurePreferences, UnitConversion } from '$lib/taxonomy/preferences.js';

export interface FoundTemperature {
	readonly sourceText: string;
	readonly index: number;
	readonly value: number;
	readonly unitId: string;
}

type UnitNames = readonly { readonly id: string; readonly alias: string }[];
type Units = Readonly<Record<string, UnitConversion>>;

const escapeRegExp = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Matches a name in running text: `°` also matches `º`, and spaces stretch. */
const patternFor = (alias: string): string =>
	escapeRegExp(alias.trim()).replace(/°/gu, '[°º]').replace(/ /gu, '\\s+');

/** Returns a function that lists the temperatures in a text ("350°F"), in text order. */
export const createTemperatureFinder = (
	names: UnitNames,
	units: Units
): ((text: string) => FoundTemperature[]) => {
	const temperatures = names.filter(({ id }) => units[id]?.baseUnitId === TEMPERATURE_FAMILY);
	if (temperatures.length === 0) return () => [];
	const unitIdByName = new Map(temperatures.map(({ id, alias }) => [normalizedAlias(alias), id]));
	const patterns = [
		...new Set(temperatures.flatMap(({ alias }) => [alias, normalizedAlias(alias)]))
	]
		.toSorted((left, right) => right.length - left.length)
		.map(patternFor);
	const pattern = new RegExp(
		String.raw`(-?\d+(?:[.,]\d+)?)\s*(${patterns.join('|')})(?![\p{L}\d])`,
		'giu'
	);
	return (text) =>
		[...text.matchAll(pattern)].flatMap(({ 0: match, 1: number, 2: name, index }) => {
			const unitId = unitIdByName.get(normalizedAlias(name ?? ''));
			if (!unitId) return [];
			// The dash in "180-200°C" and "350°F-375°F" is a range. In "at -4°F" it is a minus.
			const followsNumber = /(?:\d\s*|[\p{L}°º])$/u.test(text.slice(0, index));
			const skip = number!.startsWith('-') && followsNumber ? 1 : 0;
			const value = Number(number!.slice(skip).replace(',', '.'));
			return [{ sourceText: match.slice(skip), index: index + skip, value, unitId }];
		});
};

const rangeStart = /(\d+)(\s*[-–—]\s*)$/u;

const formatTemperature = (value: number): string => {
	if (Math.abs(value) >= 100) return String(Math.round(value / 5) * 5);
	const rounded = Math.round(value);
	return String(Math.abs(value - rounded) < 0.25 ? rounded : Math.round(value * 100) / 100);
};

/** Kept, because each one goes through more than a thousand names and a recipe has many steps. */
const findersByPreferences = new WeakMap<
	MeasurePreferences,
	ReturnType<typeof createTemperatureFinder>
>();

/** Shows the temperatures in one instruction in the reader's unit. */
export const convertInstructionTemperatures = (
	instruction: string,
	preferences: MeasurePreferences
): string => {
	const { units, unitChoices, regionalUnits, unitLabels, unitNames } = preferences;
	const targetId =
		unitChoices[TEMPERATURE_FAMILY]?.unitIds[0] ?? regionalUnits[TEMPERATURE_FAMILY]?.[0];
	const target = units[targetId ?? ''];
	if (!targetId || !target) return instruction;
	const label = unitLabels[targetId]?.one ?? targetId;

	let result = '';
	let position = 0;
	const findTemperatures =
		findersByPreferences.get(preferences) ?? createTemperatureFinder(unitNames, units);
	findersByPreferences.set(preferences, findTemperatures);
	for (const found of findTemperatures(instruction)) {
		const source = units[found.unitId];
		if (!source || found.unitId === targetId) continue;
		const show = (value: number) =>
			formatTemperature(fromBaseQuantity(toBaseQuantity(value, source), target));
		// "180-200°C" names the unit once, for both ends.
		const before = instruction
			.slice(position, found.index)
			.replace(rangeStart, (_, from: string, dash: string) => show(Number(from)) + dash);
		result += `${before}${show(found.value)}${label}`;
		position = found.index + found.sourceText.length;
	}
	return result + instruction.slice(position);
};
