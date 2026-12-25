import { collectCatalogIds, unlinkUnknownRows } from '$lib/client/local/catalog-usage.js';
import type { MaalDatabase } from '$lib/client/local/database.js';
import type { StoredMeal } from '$lib/domain/meals/schema.js';
import type { StoredRecipe } from '$lib/domain/recipes/schema.js';
import { isShippedId } from '$lib/domain/taxonomy/schema.js';

import { resolveLocalHouseholdSyncCapability } from './household-capability.js';

/** Failed pushes after which a record stops waiting for foods and units that will not arrive. */
const PATIENCE = 3;

/**
 * The recipe or meal to push once the server has kept answering `catalog_row_pending`. A food that a
 * household keeps never reaches the server while that household does not sync, and is gone from it
 * once the household is. The record then goes up without those links, so its lines keep the recipe's
 * own words and nothing behind it in the queue waits. Links that can still arrive stay.
 */
export const withoutUnsentRows = async <A>(
	database: MaalDatabase,
	workosUserId: string,
	aggregate: A,
	attempts: number,
	now: Date
): Promise<A> => {
	const record = aggregate as StoredRecipe | StoredMeal;
	if (attempts < PATIENCE || !('ingredients' in record)) return aggregate;
	const used = new Set<string>();
	collectCatalogIds(record, used);
	const ids = [...used];
	const rows = [...(await database.foods.bulkGet(ids)), ...(await database.units.bulkGet(ids))];
	const arriving = new Set<string>();
	for (const row of rows) {
		if (row === undefined) continue;
		if (
			typeof row.householdId !== 'string' ||
			(await resolveLocalHouseholdSyncCapability(database, workosUserId, row.householdId, now))
				.enabled
		) {
			arriving.add(row.id);
		}
	}
	// The server has every shipped row, also when this device has yet to install it.
	return unlinkUnknownRows(record, (id) => isShippedId(id) || arriving.has(id)) as A;
};
