/** Shows a recipe's ingredient lines in the units of the person reading them. */
import type { RecipeIngredient } from '$lib/domain/recipes/schema.js';
import {
	convertMeasure,
	formatAmount,
	formatMeasure,
	isScaled,
	usesUnit,
	type Measure
} from '$lib/taxonomy/measures.js';
import type { MeasurePreferences } from '$lib/taxonomy/preferences.js';
import {
	createMeasureReader,
	ingredientUnitNames,
	recipeLanguage,
	type MeasureReader
} from '$lib/taxonomy/reading.js';

/** The parts of a stored ingredient that its line is shown from. */
export type IngredientLine = Pick<
	RecipeIngredient,
	| 'originalText'
	| 'sourceUnitLabel'
	| 'sourceFoodLabel'
	| 'foodId'
	| 'quantity'
	| 'quantityMax'
	| 'unitId'
>;

interface Context {
	readonly preferences: MeasurePreferences;
	readonly reader: MeasureReader;
	readonly scale: number;
	/** Scales the amounts a text calls a total, where `scale` leaves sizes alone. */
	readonly totalScale?: number;
}

/** A measure, and the recipe's own word for its unit. */
interface WrittenMeasure {
	readonly measure: Measure;
	readonly unitText: string | null;
}

/** The line gives a size per piece, which more pieces do not change: "400 g each". */
const perPiece =
	/(?:^|[^\p{L}])(?:each|per|elk|à|chacune?|cada|ciascun[oa]|je|styck)(?:$|[^\p{L}])/iu;
/**
 * The amount is for all pieces together: "800 g total", "in totaal 800 g". In "400 g each for a total
 * of 800 g", the word belongs to the amount after it.
 */
const totalAfter = /^[^(),;\d]*(?:tota|gesamt)[^(),;\d]*(?:$|[(),;])/iu;
const totalBefore = /(?:tota|gesamt)[^(),;\d]*$/iu;
/** Opens the same amount in another unit: "1 cup (240 ml) milk", "250g/9oz flour". */
const opensAlternative = /^\s*(?:\(\s*(?:(?:about|approx\.?|ca\.?|circa)\s+|[~±])?|[/|]\s*)/iu;
/** What can stand between the amount and the food: "(400 g)" or "x 400 g". */
const beforeFood = /^\s*(?:\([^)]*\)|[x×]\s*[\d.,]+\s*[^\s\d]*)/u;
const priceSign = /[$€£]\s?$/u;

const scalePrice = (price: string, scale: number): string => {
	const scaled = (Number(price.replace(',', '.')) * scale).toFixed(2);
	return price.includes(',') ? scaled.replace('.', ',') : scaled;
};

/** Writes a measure for the reader, keeping the recipe's own word for a unit that never converts. */
const showMeasure = (
	{ measure, unitText }: WrittenMeasure,
	{ preferences, scale }: Pick<Context, 'preferences' | 'scale'>,
	foodId: string | null = null
): string => {
	const unit = preferences.units[measure.unitId ?? ''];
	// The catalog does not know this unit, so the amount is not a count of the food either.
	const countsFood = unit !== undefined || unitText === null;
	const shown = convertMeasure(measure, preferences, {
		scale,
		foodId: countsFood ? foodId : null
	});
	const keepsWord =
		unitText !== null &&
		(!unit ||
			(shown === measure &&
				!isScaled(unit) &&
				!preferences.unitLabels[measure.unitId ?? '']?.chosen));
	return keepsWord
		? `${formatAmount(shown, preferences.locale)} ${unitText}`
		: formatMeasure(shown, preferences);
};

/** Whether the number between these texts is all its brackets say: "(about 8)", "(1 stick)". */
const fillsBrackets = (before: string, after: string): boolean =>
	/\(\s*(?:(?:about|approx\.?|ca\.?|circa)\s+)?$/iu.test(before) &&
	/^\s*(?!(?:cm|mm|inch(?:es)?)\b)\p{L}*\s*\)/iu.test(after);

/**
 * Converts and scales every amount inside free text. A bare number, such as the 4 in "cut in 4",
 * scales only when it says the main amount again or `isWholeLine` says it may be that amount.
 */
const rewriteAmounts = (text: string, context: Context, isWholeLine = false): string => {
	const { reader } = context;
	let result = '';
	let position = 0;
	for (const { index } of text.matchAll(/[\p{Nd}\p{No}]/gu)) {
		const before = text.slice(0, index);
		if (index < position || /[\p{L}\p{Nd}/⁄.,]$/u.test(before)) continue;
		const price = priceSign.test(before) ? /^\d+(?:[.,]\d+)?/.exec(text.slice(index))?.[0] : null;
		const read = price ? null : reader.measureAt(text, index);
		if (!price && !read) continue;

		const end = price ? index + price.length : read!.end;
		const written = text.slice(index, end);
		const isTotal = totalAfter.test(text.slice(end)) || totalBefore.test(before);
		const scale = isTotal ? (context.totalScale ?? context.scale) : context.scale;
		result += text.slice(position, index);
		position = end;
		if (price) {
			result += scale === 1 ? price : scalePrice(price, scale);
		} else if (
			read?.amount &&
			(read.unitId !== null ||
				(scale !== 1 && (isWholeLine || fillsBrackets(before, text.slice(end)))))
		) {
			const measure = { ...read.amount, unitId: read.unitId };
			result += showMeasure({ measure, unitText: read.unitText }, { ...context, scale });
		} else {
			result += written;
		}
	}
	return result + text.slice(position);
};

/** The same amount given again right after the first, and the text that follows it. */
const readAlternative = (
	text: string,
	reader: MeasureReader
): (WrittenMeasure & { rest: string }) | null => {
	const opening = opensAlternative.exec(text)?.[0];
	if (opening === undefined) return null;
	const read = reader.measureAt(text, opening.length);
	if (!read?.amount || read.unitId === null) return null;
	const after = text.slice(read.end);
	const closing = opening.includes('(') ? /^\s*\)/.exec(after)?.[0] : '';
	return closing === undefined
		? null
		: {
				measure: { ...read.amount, unitId: read.unitId },
				unitText: read.unitText,
				rest: after.slice(closing.length)
			};
};

/** Uses the person's own name for the food, and keeps what the recipe adds to it: ", chopped". */
const nameFood = (label: string, foodId: string | null, preferences: MeasurePreferences) => {
	const name = preferences.foods[foodId ?? '']?.name;
	return name ? label.replace(/^(\s*)[^,;(]*[^,;(\s]/u, (_, space: string) => space + name) : label;
};

const displayIngredient = (line: IngredientLine, context: Context): string => {
	const { preferences, reader, scale } = context;
	if (line.quantity === null) return rewriteAmounts(line.originalText, context, true);

	// A line can name a unit that is not in the catalog here (spec §5.5). Then its own word decides.
	const known = preferences.units[line.unitId ?? ''] ? line.unitId : null;
	const unitId =
		known ?? (line.sourceUnitLabel === null ? null : reader.unitFor(line.sourceUnitLabel));
	const unit = preferences.units[unitId ?? ''];
	const isAmount = unit !== undefined && isScaled(unit);
	let main: WrittenMeasure = {
		measure: { quantity: line.quantity, quantityMax: line.quantityMax, unitId },
		unitText: line.sourceUnitLabel
	};
	let label = line.sourceFoodLabel;

	// "1 cup (120 g) flour" gives the amount twice, unlike the size in "2 (400 g) cans". When the
	// recipe already says it in the reader's units, its own number beats any conversion.
	const alternative = isAmount ? readAlternative(label, reader) : null;
	let before = alternative ? label.slice(0, -alternative.rest.length || undefined) : '';
	if (alternative) {
		const other = alternative.measure.unitId;
		const switches = !usesUnit(unitId, preferences) && usesUnit(other, preferences);
		const repeats = preferences.units[other ?? '']?.baseUnitId === unit?.baseUnitId;
		label = alternative.rest;
		if (switches) main = alternative;
		if (switches || repeats) before = '';
	} else {
		before = beforeFood.exec(label)?.[0] ?? '';
		label = label.slice(before.length);
	}

	const givesSizes = !isAmount && (line.sourceUnitLabel !== null || perPiece.test(label));
	const sizes = { ...context, scale: 1, totalScale: scale };
	const described =
		rewriteAmounts(before, isAmount ? context : sizes) +
		rewriteAmounts(nameFood(label, line.foodId, preferences), givesSizes ? sizes : context);
	return `${showMeasure(main, { preferences, scale }, line.foodId)} ${described.trim()}`;
};

const namesByPreferences = new WeakMap<
	MeasurePreferences,
	ReturnType<typeof ingredientUnitNames>
>();

/** The same list for the same preferences, so the readers made from it serve every recipe. */
const unitNamesOf = (preferences: MeasurePreferences) => {
	const names =
		namesByPreferences.get(preferences) ??
		ingredientUnitNames(preferences.unitNames, preferences.units);
	namesByPreferences.set(preferences, names);
	return names;
};

/** Shows the lines of one recipe, read in the recipe's language, for `scale` times its servings. */
export const displayIngredients = (
	lines: readonly IngredientLine[],
	{
		preferences,
		language,
		scale = 1
	}: { preferences: MeasurePreferences; language: string | null; scale?: number }
): string[] => {
	const names = unitNamesOf(preferences);
	const text = lines.map(({ originalText }) => originalText);
	const reader = createMeasureReader(names, recipeLanguage(language, text, names));
	return lines.map((line) => displayIngredient(line, { preferences, reader, scale }));
};
