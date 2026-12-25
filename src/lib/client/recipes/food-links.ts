/**
 * Links ingredient lines to their foods after a recipe is saved. Reading thousands of food names takes
 * too long to make a save wait, and on a new device they are still installing. A save stores the
 * person's words and notes the recipe here, in the same transaction, so a closed tab loses nothing.
 */
import Dexie from 'dexie';
import { Schema } from 'effect';
import { uuidv7 } from 'uuidv7';

import { catalogReady, hasCurrentCatalog, type MaalDatabase } from '$lib/client/local/database.js';
import type { MetaRecord } from '$lib/client/local/records.js';
import { loadRecipeCatalog } from '$lib/client/taxonomy/effective-preferences.js';
import {
	StoredRecipeSchema,
	isRecipeAggregate,
	type RecipeAggregate,
	type RecipeIngredient,
	type StoredRecipe
} from '$lib/domain/recipes/schema.js';
import { RecipeVersionSchema } from '$lib/domain/recipes/versions.js';
import { createRecipeReader, type RecipeCatalog } from '$lib/recipes/source-normalization.js';

const WAITING_PREFIX = 'recipeWaitingForFoods:';

/** The note that a recipe has lines to link. Store it with the recipe. Every save writes a new one. */
export const waitingForFoods = (recipeId: string): MetaRecord => ({
	key: `${WAITING_PREFIX}${recipeId}`,
	value: uuidv7(),
	updatedAt: new Date().toISOString() as MetaRecord['updatedAt']
});

/**
 * Whether a write leaves a new or changed line without a food. A new amount or unit counts too: the
 * catalog can know the food by now.
 */
export const addsUnlinkedLine = (
	before: StoredRecipe | undefined,
	after: StoredRecipe
): boolean => {
	if (!isRecipeAggregate(after)) return false;
	const known = new Map(
		before && isRecipeAggregate(before)
			? before.ingredients.map(({ id, originalText }) => [id, originalText])
			: []
	);
	return after.ingredients.some(
		({ id, foodId, originalText }) => foodId === null && known.get(id) !== originalText
	);
};

/**
 * The food each line of a recipe and its versions names, by the words of the line. A version can hold
 * words the recipe no longer has. Where both have them, the recipe decides.
 */
const findFoods = (
	recipe: RecipeAggregate,
	versions: readonly RecipeAggregate[],
	catalog: RecipeCatalog
): ReadonlyMap<string, string> => {
	const reader = createRecipeReader(catalog, {
		language: recipe.sourceLanguage,
		lines: recipe.ingredients.map(({ originalText }) => originalText)
	});
	const lines = [...versions, recipe].flatMap(({ ingredients }) => ingredients);
	return new Map(
		lines.flatMap(({ foodId, sourceFoodLabel: item }) => {
			const found = foodId ?? reader.readParts({ amount: '', unit: '', item }).foodId;
			return found === null ? [] : [[item, found] as const];
		})
	);
};

const withFoods = (
	ingredients: readonly RecipeIngredient[],
	foods: ReadonlyMap<string, string>
): RecipeIngredient[] =>
	ingredients.map((line) =>
		line.foodId === null ? { ...line, foodId: foods.get(line.sourceFoodLabel) ?? null } : line
	);

const linkWaiting = async (database: MaalDatabase): Promise<void> => {
	const waiting = () => database.meta.where('key').startsWith(WAITING_PREFIX);
	if ((await waiting().count()) === 0) return;
	await catalogReady(database);
	// Offline, the foods come at a later start, and so do the links.
	if (!(await hasCurrentCatalog(database))) return;

	const notes = await waiting().toArray();
	const stored = await database.recipes.bulkGet(
		notes.map(({ key }) => key.slice(WAITING_PREFIX.length))
	);
	const recipes = stored.flatMap((row) => {
		const recipe = Schema.decodeUnknownOption(StoredRecipeSchema)(row);
		return recipe._tag === 'Some' && isRecipeAggregate(recipe.value) ? [recipe.value] : [];
	});
	for (const [ownerUserId, owned] of Map.groupBy(recipes, (recipe) => recipe.ownerUserId)) {
		const catalog = await loadRecipeCatalog(database, ownerUserId);
		for (const recipe of owned) {
			const versions = await database.recipeVersions.where('recipeId').equals(recipe.id).toArray();
			const contents = versions.flatMap((row) => {
				const version = Schema.decodeUnknownOption(RecipeVersionSchema)(row);
				return version._tag === 'Some' ? (version.value.recipe ?? []) : [];
			});
			const foods = findFoods(recipe, contents, catalog);
			if (foods.size === 0) continue;
			// Fills empty links and nothing else. The person's edit keeps its time and its clocks, so this
			// never wins from a newer one, and a line they changed meanwhile has other words.
			await database.transaction('rw', database.recipes, database.recipeVersions, async () => {
				await database.recipes
					.where('id')
					.equals(recipe.id)
					.modify((row) => {
						const current = row as unknown as { ingredients?: RecipeIngredient[] };
						if (current.ingredients) current.ingredients = withFoods(current.ingredients, foods);
					});
				await database.recipeVersions
					.where('recipeId')
					.equals(recipe.id)
					.modify((row) => {
						const { recipe: content } = row as unknown as {
							recipe: { ingredients: RecipeIngredient[] } | null;
						};
						if (content) content.ingredients = withFoods(content.ingredients, foods);
					});
			});
		}
	}
	// A recipe saved again meanwhile has a new note, for the next run.
	const done = new Set(notes.map(({ value }) => value));
	await waiting()
		.filter(({ value }) => done.has(value))
		.delete();
};

const running = new WeakMap<MaalDatabase, Promise<void>>();

/**
 * Links the lines of every recipe that waits for its foods. It never fails: what it could not do, it
 * does at the next start. A sync waits for this before it uploads, so the links travel with the recipe.
 */
export const linkRecipeFoods = (database: MaalDatabase): Promise<void> => {
	const run = (running.get(database) ?? Promise.resolve()).then(() =>
		// A save may call this from inside its own transaction.
		Dexie.ignoreTransaction(() => linkWaiting(database)).catch((error: unknown) => {
			if (database.isOpen()) console.warn('Some recipe lines have no food yet.', error);
		})
	);
	running.set(database, run);
	return run;
};
