import type { MaalDatabase } from '$lib/client/local/database.js';
import type { StoredRecipe } from '$lib/domain/recipes/schema.js';

/**
 * Keeps this device's links from a recipe's lines to foods and units where the server has none for
 * the same words. The server lacks what a household without sync keeps to itself, and those links
 * still work here. One to a row this device doesn't have goes, as when its household was deleted.
 */
const withLocalLinks = async (
	database: MaalDatabase,
	synced: StoredRecipe,
	local: StoredRecipe | undefined
): Promise<StoredRecipe> => {
	if (!('ingredients' in synced) || !local || !('ingredients' in local)) return synced;
	const localById = new Map(local.ingredients.map((line) => [line.id, line]));
	const ingredients = await Promise.all(
		synced.ingredients.map(async (line) => {
			const known = localById.get(line.id);
			if (known?.originalText !== line.originalText) return line;
			const { foodId, unitId, baseUnitId } = known;
			const keepsFood =
				line.foodId === null && foodId !== null && (await database.foods.get(foodId));
			const keepsUnit =
				line.unitId === null && unitId !== null && (await database.units.get(unitId));
			return { ...line, ...(keepsFood && { foodId }), ...(keepsUnit && { unitId, baseUnitId }) };
		})
	);
	return { ...synced, ingredients };
};

/**
 * Stores a synced aggregate, or removes it when `aggregate` is undefined. Its transaction covers
 * `foods` and `units` too, which a recipe looks its links up in.
 */
export const storeSyncedAggregate = async (
	database: MaalDatabase,
	store: string,
	entityId: string,
	aggregate: unknown
): Promise<void> => {
	const table = database.table(store);
	if (aggregate === undefined) await table.delete(entityId);
	else if (store === 'recipes') {
		await table.put(
			await withLocalLinks(database, aggregate as StoredRecipe, await table.get(entityId))
		);
	} else await table.put(aggregate);
};
