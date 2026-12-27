/** Reads amounts and units from recipe text the way the recipe's own language writes them. */
import { DURATION_FAMILY, TEMPERATURE_FAMILY } from '$lib/domain/taxonomy/regional-units.js';

import { indexNames, languageOf, normalizedAlias, type NameRow } from './aliases.js';

/** An amount, or a range when `quantityMax` is set. */
export interface Amount {
	readonly quantity: number;
	readonly quantityMax: number | null;
}

export interface ReadMeasure {
	/** Null when the text is an amount nobody can read for certain, such as "1-1/2". */
	readonly amount: Amount | null;
	readonly amountText: string;
	readonly unitId: string | null;
	readonly unitText: string | null;
	/** Where the measure ends in the text it was read from. */
	readonly end: number;
}

export interface MeasureReader {
	readonly language: string | null;
	readonly unitFor: (name: string) => string | null;
	readonly amountFor: (text: string) => Amount | null;
	/** The measure that starts exactly at `start`. */
	readonly measureAt: (text: string, start?: number) => ReadMeasure | null;
}

const fractions: Readonly<Record<string, number>> = {
	'¼': 1 / 4,
	'½': 1 / 2,
	'¾': 3 / 4,
	'⅓': 1 / 3,
	'⅔': 2 / 3,
	'⅕': 1 / 5,
	'⅖': 2 / 5,
	'⅗': 3 / 5,
	'⅘': 4 / 5,
	'⅙': 1 / 6,
	'⅚': 5 / 6,
	'⅛': 1 / 8,
	'⅜': 3 / 8,
	'⅝': 5 / 8,
	'⅞': 7 / 8
};

const fraction = `[${Object.keys(fractions).join('')}]`;
const plain = String.raw`\d+(?:[.,'’]\d+)*`;
/** Digits grouped by spaces: "1 500". In "2 400-g cans" the 2 counts the cans. */
const spaced = String.raw`\d{1,3}(?:[ \u00a0\u202f]\d{3})+(?![.,]?\d|-\p{L})`;
/** The words the app's languages put between the ends of a range: "2 to 3", "2 à 3", "2 of 3". */
const rangeWords = 'to|or|tot|of|bis|oder|till|til|eller|à|a|ou|o';
const range = String.raw`(?:\s*[-–—]\s*|\s+(?:${rangeWords})\s+)`;

const numberSource = (groupsWithSpaces: boolean): string =>
	`(?:${[
		String.raw`\d+\s+\d+[/⁄]\d+`,
		String.raw`\d+[/⁄]\d+`,
		String.raw`${plain}\s?${fraction}`,
		fraction,
		...(groupsWithSpaces ? [spaced] : []),
		plain
	].join('|')})`;

/** Matches one amount or range, capturing both ends. */
const amountSource = (groupsWithSpaces = false): string => {
	const number = numberSource(groupsWithSpaces);
	return `(${number})(?:${range}(${number}))?`;
};

/** How a language writes 1234.5, or null when the language is not known. */
const separatorsOf = (language: string | null): { decimal: string; group: string } | null => {
	if (language === null) return null;
	const parts = new Intl.NumberFormat(language).formatToParts(1_234_567.5);
	const valueOf = (type: string) => parts.find((part) => part.type === type)?.value ?? '';
	return { decimal: valueOf('decimal'), group: valueOf('group') };
};

const readPlainNumber = (text: string, decimal: string | null): number | null => {
	// "1 500 g" is one number in French, and "2 400 g cans" is two in English.
	if (decimal === null && /\s/u.test(text)) return null;
	const value = text.replace(/[\s'’](?=\d{3}(?!\d))/gu, '');
	const separators = [...value.matchAll(/[.,]/g)].map(([separator]) => separator);
	if (separators.length === 0) return /^\d+$/.test(value) ? Number(value) : null;

	const last = separators.at(-1)!;
	const [head = '', tail = ''] = [
		value.slice(0, value.lastIndexOf(last)),
		value.slice(value.lastIndexOf(last) + 1)
	];
	const grouped = /^\d{1,3}(?:([.,])\d{3})(?:\1\d{3})*$/;
	if (separators.length > 1) {
		// "1.500,5" ends in decimals; "1.500.000" is groups all the way.
		if (grouped.test(value)) return Number(value.replace(/[.,]/g, ''));
		return grouped.test(head) && !head.includes(last)
			? Number(`${head.replace(/[.,]/g, '')}.${tail}`)
			: null;
	}
	// Only "1.500" and "1,500" are ambiguous: exactly three digits after 1 to 999.
	if (/^[1-9]\d{0,2}$/.test(head) && tail.length === 3) {
		if (decimal === null) return null;
		if (last !== decimal) return Number(head + tail);
	}
	return Number(`${head}.${tail}`);
};

const readNumber = (text: string, decimal: string | null): number | null => {
	const ratio = /^(?:(\d+)\s+)?(\d+)[/⁄](\d+)$/.exec(text);
	if (ratio) {
		const value = Number(ratio[1] ?? 0) + Number(ratio[2]) / Number(ratio[3]);
		return Number.isFinite(value) ? value : null;
	}
	const last = fractions[text.at(-1) ?? ''];
	if (last === undefined) return readPlainNumber(text, decimal);
	const whole = text.slice(0, -1).trim();
	const value = whole === '' ? 0 : readPlainNumber(whole, decimal);
	return value === null ? null : value + last;
};

/** What may follow a number that has no unit. "7up", "15%" and "2-inch" are not amounts. */
const endsAmount = /^(?:$|[\s(),;:/|\]]|\.(?!\d)|[x×](?=[\s\d]))/u;
const unitWord = String.raw`[^\s()/|,;:\d]+`;
const unitWords = new RegExp(String.raw`^\s*${unitWord}(?:\s+${unitWord})*`, 'u');

/** Reads measures with these unit names, preferring the names and numbers of `language`. */
export const createMeasureReader = (
	unitNames: readonly NameRow[],
	language: string | null
): MeasureReader => {
	const units = indexNames(unitNames, language);
	const mostWords = Math.max(1, ...[...units.keys()].map((name) => name.split(' ').length));
	const separators = separatorsOf(language);
	const source = amountSource(separators === null || /^\s$/u.test(separators.group));
	const whole = new RegExp(`^${source}$`, 'iu');

	const unitFor = (name: string): string | null => units.get(normalizedAlias(name)) ?? null;

	const amountFor = (text: string): Amount | null => {
		const match = whole.exec(text.trim());
		if (!match) return null;
		const decimal = separators?.decimal ?? null;
		const quantity = readNumber(match[1]!, decimal);
		if (quantity === null) return null;
		if (match[2] === undefined) return { quantity, quantityMax: null };
		const quantityMax = readNumber(match[2], decimal);
		return quantityMax !== null && quantityMax > quantity ? { quantity, quantityMax } : null;
	};

	const measureAt = (text: string, start = 0): ReadMeasure | null => {
		const pattern = new RegExp(source, 'iuy');
		pattern.lastIndex = start;
		const amountText = pattern.exec(text)?.[0];
		if (amountText === undefined) return null;
		const amountEnd = start + amountText.length;
		const rest = text.slice(amountEnd);
		const read = { amount: amountFor(amountText), amountText };

		// "fl oz" and "fluid ounce" are two words, so the longest name goes first.
		// In brackets, "(15-ounce)" is a size. Elsewhere, "4 6-oz fillets" needs its dash to make sense.
		const hyphen = text[start - 1] === '(' && rest.startsWith('-') ? 1 : 0;
		const named = unitWords.exec(rest.slice(hyphen))?.[0] ?? '';
		const words = [...named.matchAll(/\S+/gu)].slice(0, mostWords);
		for (const word of words.toReversed()) {
			const unitEnd = hyphen + word.index + word[0].length;
			const unitText = rest.slice(hyphen, unitEnd).trim();
			const unitId = unitFor(unitText);
			if (unitId) return { ...read, unitId, unitText, end: amountEnd + unitEnd };
		}
		return endsAmount.test(rest) ? { ...read, unitId: null, unitText: null, end: amountEnd } : null;
	};

	return { language, unitFor, amountFor, measureAt };
};

const readersByLanguage = new WeakMap<readonly NameRow[], Map<string | null, MeasureReader>>();

/** `createMeasureReader`, kept for the next recipe in this language: it indexes every unit name. */
export const measureReaderFor = (
	unitNames: readonly NameRow[],
	language: string | null
): MeasureReader => {
	const readers = readersByLanguage.get(unitNames) ?? new Map<string | null, MeasureReader>();
	readersByLanguage.set(unitNames, readers);
	const reader = readers.get(language) ?? createMeasureReader(unitNames, language);
	readers.set(language, reader);
	return reader;
};

/** Unit names an ingredient can use. Without this, the "c" of "2 c flour" could be Celsius. */
export const ingredientUnitNames = (
	names: readonly NameRow[],
	units: Readonly<Record<string, { readonly baseUnitId: string }>>
): NameRow[] =>
	names.filter(({ id }) => {
		const family = units[id]?.baseUnitId;
		return family !== undefined && family !== TEMPERATURE_FAMILY && family !== DURATION_FAMILY;
	});

/** The locale a page or recipe declares ("nl_NL"), or null when it is not one ("Dutch"). */
export const languageTag = (value: string | null): string | null => {
	const tag = value?.trim().replaceAll('_', '-') ?? '';
	if (!/^[a-z]{2,3}(?:-|$)/i.test(tag)) return null;
	try {
		return new Intl.Locale(tag).toString();
	} catch {
		return null;
	}
};

const readersByNames = new WeakMap<readonly NameRow[], ReadonlyMap<string, MeasureReader>>();

/** One reader for each language that has unit names. Kept, because each one indexes hundreds of names. */
const readersOf = (unitNames: readonly NameRow[]): ReadonlyMap<string, MeasureReader> => {
	const readers =
		readersByNames.get(unitNames) ??
		new Map(
			[...Map.groupBy(unitNames, ({ locale }) => languageOf(locale))].map(([language, names]) => [
				language,
				createMeasureReader(names, language)
			])
		);
	readersByNames.set(unitNames, readers);
	return readers;
};

/** The language whose unit names fit the most ingredient lines, or null when none stands out. */
const guessLanguage = (lines: readonly string[], unitNames: readonly NameRow[]): string | null => {
	const [best, next] = [...readersOf(unitNames)]
		.map(([language, reader]) => {
			const fits = lines.filter((line) => reader.measureAt(line.trimStart())?.unitId).length;
			return { language, fits };
		})
		.toSorted((left, right) => right.fits - left.fits);
	return best && best.fits > (next?.fits ?? 0) ? best.language : null;
};

/** The language to read a recipe in: the one it declares, else the one its units are written in. */
export const recipeLanguage = (
	declared: string | null,
	lines: readonly string[],
	unitNames: readonly NameRow[]
): string | null => languageTag(declared) ?? guessLanguage(lines, unitNames);
