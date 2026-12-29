import type { MaalDatabase } from '$lib/client/local/database.js';
import { loadRecipeCatalog } from '$lib/client/taxonomy/effective-preferences.js';
import { createRecipeReader } from '$lib/recipes/source-normalization.js';

import { saveGroceries, type GroceryCommandContext } from './commands.js';

/**
 * Finds the food and amount in what someone typed, such as "2 kg potatoes", so it adds up with the
 * plan. Reading thousands of food names takes a while, so the item is on the list before this starts.
 * Without a known food, the words stay exactly as they are.
 */
export const linkTypedItem = async (
	database: MaalDatabase,
	context: GroceryCommandContext,
	itemId: string,
	reader: { readonly workosUserId: string; readonly locale: string }
): Promise<void> => {
	const catalog = await loadRecipeCatalog(database, reader.workosUserId);
	const item = await database.groceryItems.get(itemId);
	if (!item || item.deletedAt !== null || item.foodId !== null) return;
	const { foodId, sourceFoodLabel, quantity, quantityMax, unitId } = createRecipeReader(catalog, {
		language: reader.locale,
		lines: [item.label]
	}).readLine(item.label);
	if (foodId === null) return;
	await saveGroceries(database, context, [
		{
			kind: 'groceryItem',
			id: itemId,
			fields: {
				foodId,
				label: sourceFoodLabel,
				quantity: quantityMax ?? quantity,
				unitId,
				// Someone can have bought it already.
				boughtAt: item.boughtAt
			}
		}
	]);
};
