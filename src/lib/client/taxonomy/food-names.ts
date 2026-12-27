/**
 * The one place that reads food names. The names people add are rows in `foodAliases`. The thousands
 * that ship with the app are ten rows in `foodNames`, one per language, because a row for each took
 * seconds to store. Everyone else gets both as catalog rows and never knows which is which.
 */
import type { MaalDatabase } from '$lib/client/local/database.js';
import type { FoodAlias } from '$lib/domain/taxonomy/schema.js';
import {
	findShippedFoodAlias,
	isShippedFoodAliasId,
	languageOfFoodAliasId,
	shippedFoodAliases,
	type ShippedFoodNames
} from '$lib/domain/taxonomy/seed/shipped.js';
import { languageOf } from '$lib/taxonomy/aliases.js';

const readShipped = async (database: MaalDatabase, languages: Iterable<string>) =>
	(await database.foodNames.bulkGet([...new Set(languages)])).filter(
		(names) => names !== undefined
	);

/**
 * Every name people added, plus the shipped ones: in all languages, or only those of `locales`, and
 * of all foods, or only of `foodId`. Ask for no more than you need, because there are thousands.
 */
export const readFoodAliases = async (
	database: MaalDatabase,
	{ locales, foodId }: { locales?: Iterable<string>; foodId?: string } = {}
): Promise<FoodAlias[]> => {
	const [added, shipped] = await Promise.all([
		database.foodAliases.toArray(),
		locales === undefined
			? database.foodNames.toArray()
			: readShipped(database, [...locales].map(languageOf))
	]);
	return [
		...(foodId === undefined ? added : added.filter((row) => row.foodId === foodId)),
		...shipped.flatMap((names) => shippedFoodAliases(names.locales, foodId))
	];
};

/**
 * The names with these IDs, in the same order, and `undefined` for an ID without a name. It reads
 * `foodNames` only for the ID of a shipped name, so a transaction for people's own names can leave
 * that store out.
 */
export const getFoodAliases = async (
	database: MaalDatabase,
	ids: readonly string[]
): Promise<(FoodAlias | undefined)[]> => {
	// Even an empty read waits for the names that are being written.
	if (ids.length === 0) return [];
	// Until a device from before `foodNames` has replaced them, its shipped names are rows here too.
	const rows = await database.foodAliases.bulkGet([...ids]);
	const missing = ids.filter((id, index) => !rows[index] && isShippedFoodAliasId(id));
	if (missing.length === 0) return rows;
	const shipped = await readShipped(database, missing.map(languageOfFoodAliasId));
	const locales: ShippedFoodNames['locales'] = Object.assign(
		{},
		...shipped.map((names) => names.locales)
	);
	return ids.map((id, index) => rows[index] ?? findShippedFoodAlias(locales, id));
};
