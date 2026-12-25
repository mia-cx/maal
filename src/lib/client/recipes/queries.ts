import { Schema } from 'effect';

import type { MaalDatabase } from '$lib/client/local/database.js';
import { decodeRows, decodeRowsInParts } from '$lib/client/local/decode-rows.js';
import { LocalDecodeError } from '$lib/domain/contracts/errors.js';
import {
	RecipeAggregateSchema,
	StoredRecipeSchema,
	isRecipeAggregate,
	type RecipeAggregate
} from '$lib/domain/recipes/schema.js';

export const RECIPE_RECOVERY_DAYS = 30;

const normalizeSearch = (value: string): string[] =>
	value
		.normalize('NFKD')
		.replace(/[\u0300-\u036f]/g, '')
		.toLocaleLowerCase()
		.split(/[^\p{L}\p{N}]+/u)
		.filter(Boolean);

const newestFirst = (left: RecipeAggregate, right: RecipeAggregate): number =>
	right.updatedAt.localeCompare(left.updatedAt);

export interface RecipeLibrary {
	/** Most recently updated first. */
	readonly active: RecipeAggregate[];
	/** Deleted recipes that can still be restored, most recently deleted first. */
	readonly recoverable: RecipeAggregate[];
	/** Damaged recipes, which stay on the device but are in neither list. */
	readonly unreadableIds: string[];
}

/** One person's whole recipe library, from a single read. */
export const readRecipeLibrary = async (
	database: MaalDatabase,
	ownerUserId: string,
	now = new Date()
): Promise<RecipeLibrary> => {
	const recoveryCutoff = now.getTime() - RECIPE_RECOVERY_DAYS * 86_400_000;
	const { decoded, damaged } = await decodeRowsInParts(
		StoredRecipeSchema,
		await database.recipes.where('ownerUserId').equals(ownerUserId).toArray()
	);
	const recipes = decoded.filter(isRecipeAggregate);
	return {
		active: recipes.filter(({ deletedAt }) => deletedAt === null).toSorted(newestFirst),
		recoverable: recipes
			.filter(({ deletedAt }) => deletedAt !== null && Date.parse(deletedAt) > recoveryCutoff)
			.toSorted((left, right) => (right.deletedAt ?? '').localeCompare(left.deletedAt ?? '')),
		unreadableIds: damaged.map(({ id }) => id)
	};
};

export const listRecipes = async (
	database: MaalDatabase,
	ownerUserId: string
): Promise<RecipeAggregate[]> => (await readRecipeLibrary(database, ownerUserId)).active;

export const listRecoverableRecipes = async (
	database: MaalDatabase,
	ownerUserId: string,
	now = new Date()
): Promise<RecipeAggregate[]> => (await readRecipeLibrary(database, ownerUserId, now)).recoverable;

export const searchRecipes = async (
	database: MaalDatabase,
	ownerUserId: string,
	query: string
): Promise<RecipeAggregate[]> => {
	const tokens = normalizeSearch(query);
	if (tokens.length === 0) return listRecipes(database, ownerUserId);
	const first = tokens[0]!;
	const indexed = await database.recipes
		.where('searchTokens')
		.startsWith(first)
		.distinct()
		.toArray();
	return decodeRows(StoredRecipeSchema, indexed)
		.decoded.filter(isRecipeAggregate)
		.filter(
			(recipe) =>
				recipe.ownerUserId === ownerUserId &&
				recipe.deletedAt === null &&
				tokens.every((token) =>
					recipe.searchTokens.some((candidate) => candidate.startsWith(token))
				)
		)
		.toSorted(newestFirst);
};

export const getRecipe = async (
	database: MaalDatabase,
	ownerUserId: string,
	recipeId: string
): Promise<RecipeAggregate | undefined> => {
	const record = await database.recipes.get(recipeId);
	if (record === undefined) return;
	const [stored] = decodeRows(StoredRecipeSchema, [record]).decoded;
	if (stored === undefined) {
		throw new LocalDecodeError({
			operation: 'decode local recipe',
			message: 'A local recipe did not match its contract.'
		});
	}
	if (!isRecipeAggregate(stored) || stored.ownerUserId !== ownerUserId) return;
	return Schema.decodeUnknownSync(RecipeAggregateSchema)(stored);
};
