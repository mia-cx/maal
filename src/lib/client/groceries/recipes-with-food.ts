import type { MaalDatabase } from '$lib/client/local/database.js';
import { isDeletedRow } from '$lib/client/local/decode-rows.js';
import { nextTask } from '$lib/next-task.js';

export interface RecipeOffer {
	readonly id: string;
	readonly title: string;
}

/** Few enough to read at once without stopping the page. */
const READ_AT_ONCE = 25;

/** The recipes in someone's own menu that use one of these foods, which can be merged ones. */
export const recipesWithFood = async (
	database: MaalDatabase,
	ownerUserId: string,
	foodIds: ReadonlySet<string>
): Promise<RecipeOffer[]> => {
	const ids = await database.recipes.where('ownerUserId').equals(ownerUserId).primaryKeys();
	const found: RecipeOffer[] = [];
	for (let start = 0; start < ids.length; start += READ_AT_ONCE) {
		const rows = await database.recipes.bulkGet(ids.slice(start, start + READ_AT_ONCE));
		for (const row of rows) {
			// Only what is shown is read, so a recipe that is damaged elsewhere still counts.
			if (!row || isDeletedRow(row) || typeof row.title !== 'string') continue;
			const ingredients: unknown[] = Array.isArray(row.ingredients) ? row.ingredients : [];
			const uses = ingredients.some(
				(ingredient) =>
					typeof ingredient === 'object' &&
					ingredient !== null &&
					foodIds.has(String((ingredient as { foodId?: unknown }).foodId))
			);
			if (uses) found.push({ id: row.id, title: row.title });
		}
		await nextTask();
	}
	return found.toSorted((left, right) => left.title.localeCompare(right.title));
};
