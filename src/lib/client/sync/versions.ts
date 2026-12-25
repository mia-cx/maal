import type { MaalDatabase } from '$lib/client/local/database.js';
import type { StoredRecipe } from '$lib/domain/recipes/schema.js';
import { HOUSEHOLD_PURGE_DEVICE_ID } from '$lib/sync/contracts.js';

/**
 * Keeps this device's links from a recipe's lines to foods and units where the server has none for
 * the same words. The server lacks what a household without sync keeps to itself, and those links
 * still work here. When the lines come from a household's purge, the server says they have none.
 */
const withLocalLinks = (synced: StoredRecipe, local: StoredRecipe | undefined): StoredRecipe => {
	if (!('ingredients' in synced) || !local || !('ingredients' in local)) return synced;
	if (synced.conflictClocks.ingredients?.originDeviceId === HOUSEHOLD_PURGE_DEVICE_ID) {
		return synced;
	}
	const localById = new Map(local.ingredients.map((line) => [line.id, line]));
	return {
		...synced,
		ingredients: synced.ingredients.map((line) => {
			const known = localById.get(line.id);
			if (known?.originalText !== line.originalText) return line;
			return {
				...line,
				foodId: line.foodId ?? known.foodId,
				...(line.unitId === null && { unitId: known.unitId, baseUnitId: known.baseUnitId })
			};
		})
	};
};

/** Stores a synced aggregate, or removes it when `aggregate` is undefined. */
export const storeSyncedAggregate = async (
	database: MaalDatabase,
	store: string,
	entityId: string,
	aggregate: unknown
): Promise<void> => {
	const table = database.table(store);
	if (aggregate === undefined) await table.delete(entityId);
	else if (store === 'recipes') {
		await table.put(withLocalLinks(aggregate as StoredRecipe, await table.get(entityId)));
	} else await table.put(aggregate);
};
