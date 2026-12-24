/**
 * Turns recipe source text into structured rows with the names in the catalog. URL imports and editor
 * saves both run through here, on the Worker and in the browser, so it stays pure.
 */
import { uuidv7 } from 'uuidv7';

import type {
	InstructionEvent,
	RecipeIngredient,
	RecipeInstruction
} from '$lib/domain/recipes/schema.js';
import { toBaseQuantity } from '$lib/domain/taxonomy/conversion.js';
import {
	GLOBAL_FOOD_ALIAS_SEED,
	GLOBAL_FOOD_SEED,
	GLOBAL_UNIT_ALIAS_SEED,
	GLOBAL_UNIT_SEED
} from '$lib/domain/taxonomy/global-seed.js';
import type { TaxonomySnapshot } from '$lib/domain/taxonomy/schema.js';
import { indexNames, normalizedAlias } from '$lib/taxonomy/aliases.js';
import { createMeasureReader, ingredientUnitNames, recipeLanguage } from '$lib/taxonomy/reading.js';

import { createTemperatureFinder } from './instruction-temperatures.js';

/** The catalog rows a recipe is read with. */
export type RecipeCatalog = Pick<
	TaxonomySnapshot,
	'units' | 'unitAliases' | 'foods' | 'foodAliases'
>;

/** The catalog that ships with the app, for the Worker, which has no device tables. */
export const SHIPPED_CATALOG: RecipeCatalog = {
	units: GLOBAL_UNIT_SEED,
	unitAliases: GLOBAL_UNIT_ALIAS_SEED,
	foods: GLOBAL_FOOD_SEED,
	foodAliases: GLOBAL_FOOD_ALIAS_SEED
};

type IngredientSourceFields = Pick<
	RecipeIngredient,
	| 'originalText'
	| 'sourceAmountText'
	| 'sourceUnitLabel'
	| 'sourceFoodLabel'
	| 'foodId'
	| 'quantity'
	| 'quantityMax'
	| 'unitId'
	| 'baseUnitId'
>;

export interface RecipeReader {
	/** Splits an imported line such as "1 1/2 cups flour" into amount, unit, and food. */
	readonly readLine: (line: string) => IngredientSourceFields;
	/** Reads a line the editor already split. */
	readonly readParts: (parts: {
		amount: string;
		unit: string;
		item: string;
	}) => IngredientSourceFields;
	/** Temperature events ("350°F") found in one instruction, one per mention, in text order. */
	readonly readTemperatures: (
		instruction: Pick<RecipeInstruction, 'id' | 'text'>,
		createdAt: InstructionEvent['createdAt']
	) => InstructionEvent[];
}

const TEMPERATURE_EVENT_CONFIDENCE = 0.9;

/** The little words some languages put before a food: "200 g de farine", "1 cup of milk". */
const linkingWord = /^(?:(?:of|de|du|des|di|del|della|do|da|dos|das|af|av|van)\s+|d['’])/iu;

/** The food in "(120 g) flour, sifted", without what the recipe says about it. */
const foodNames = (label: string): string[] => {
	const name = label
		.replace(/^\s*(?:\([^)]*\)|[/|]\s*[^\s]*\d\s*\S*)\s*/u, '')
		.replace(/\s*[,;(].*$/su, '');
	return [label, name, name.replace(linkingWord, '')];
};

/**
 * Reads one recipe. `language` is what the recipe declares; without it, the unit names in `lines`
 * decide. The recipe's own words are kept exactly as given.
 */
export const createRecipeReader = (
	catalog: RecipeCatalog,
	{ language, lines }: { language: string | null; lines: readonly string[] }
): RecipeReader => {
	const units = Object.fromEntries(catalog.units.map((unit) => [unit.id, unit]));
	const unitNames = catalog.unitAliases
		.filter(({ sourceDomain }) => sourceDomain === null)
		.map((row) => ({ ...row, id: row.unitId }));
	const ingredientNames = ingredientUnitNames(unitNames, units);
	const spoken = recipeLanguage(language, lines, ingredientNames);
	const reader = createMeasureReader(ingredientNames, spoken);
	const findTemperatures = createTemperatureFinder(unitNames, units);

	const foodIdByName = indexNames(
		catalog.foodAliases
			.filter(({ sourceDomain }) => sourceDomain === null)
			.map((row) => ({ ...row, id: row.foodId })),
		spoken
	);
	const foods = new Map(catalog.foods.map((food) => [food.id, food]));
	const foodFor = (label: string): string | null => {
		for (const name of foodNames(label)) {
			const id = foodIdByName.get(normalizedAlias(name));
			if (id) return foods.get(id)?.mergedIntoId ?? id;
		}
		return null;
	};

	const readParts: RecipeReader['readParts'] = ({ amount, unit, item }) => {
		const unitId = reader.unitFor(unit);
		const read = reader.amountFor(amount);
		return {
			originalText: [amount, unit, item].filter(Boolean).join(' '),
			sourceAmountText: amount || null,
			sourceUnitLabel: unit || null,
			sourceFoodLabel: item,
			foodId: foodFor(item),
			quantity: read?.quantity ?? null,
			quantityMax: read?.quantityMax ?? null,
			unitId,
			baseUnitId: units[unitId ?? '']?.baseUnitId ?? null
		};
	};

	const readLine: RecipeReader['readLine'] = (line) => {
		const start = line.length - line.trimStart().length;
		const measure = reader.measureAt(line, start);
		const amount = measure?.amountText ?? '';
		const afterUnit = line.slice(measure?.end ?? 0).trim();
		// "3 cloves" names a food that is also a unit, and "3" alone names nothing.
		const named = afterUnit
			? { amount, unit: measure?.unitText ?? '', item: afterUnit }
			: { amount, unit: '', item: line.slice(start + amount.length).trim() };
		return {
			...readParts(named.item ? named : { amount: '', unit: '', item: line }),
			originalText: line
		};
	};

	return {
		readLine,
		readParts,
		readTemperatures: (instruction, createdAt) =>
			findTemperatures(instruction.text).flatMap(({ sourceText, value, unitId }) => {
				const unit = units[unitId];
				return unit
					? [
							{
								id: uuidv7(),
								recipeInstructionId: instruction.id,
								kind: 'temperature' as const,
								appliance: null,
								sourceText,
								value,
								unitId,
								baseValue: toBaseQuantity(value, unit),
								baseUnitId: unit.baseUnitId,
								confidence: TEMPERATURE_EVENT_CONFIDENCE,
								createdAt
							}
						]
					: [];
			})
	};
};
