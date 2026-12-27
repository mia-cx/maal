/**
 * The one place that reads the names of foods and units. The names people add are rows in
 * `foodAliases` and `unitAliases`. The thousands that ship with the app are ten records in
 * `foodNames` and ten in `unitNames`, one per language, because a row for each took seconds to store.
 * Everyone else gets both as catalog rows and never knows which is which.
 */
import type { Table } from 'dexie';

import type { MaalDatabase } from '$lib/client/local/database.js';
import {
	shippedAliasLanguage,
	shippedFoodAliases,
	type ShippedFoodNames,
	type ShippedUnitNames
} from '$lib/domain/taxonomy/seed/shipped.js';
import type { FoodAlias, UnitAlias } from '$lib/domain/taxonomy/schema.js';
import { languageOf } from '$lib/taxonomy/aliases.js';

const aliasReader = <Row extends { readonly id: string }, Names>(
	addedIn: (database: MaalDatabase) => Table<Row, string>,
	shippedIn: (database: MaalDatabase) => Table<Names, string>,
	/** With `ids`, it may leave out the rows that none of them names. */
	toRows: (names: Names, ids?: ReadonlySet<string>) => readonly Row[]
) => {
	const readLanguages = async (database: MaalDatabase, languages: Iterable<string>) =>
		(await shippedIn(database).bulkGet([...new Set(languages)])).filter(
			(names) => names !== undefined
		);
	return {
		/**
		 * Every name people added, plus the shipped ones: in all languages, or only in those of
		 * `locales`. Ask for no more than you need, because there are thousands.
		 */
		read: async (database: MaalDatabase, locales?: Iterable<string>): Promise<Row[]> => {
			const [added, shipped] = await Promise.all([
				addedIn(database).toArray(),
				locales === undefined
					? shippedIn(database).toArray()
					: readLanguages(database, [...locales].map(languageOf))
			]);
			return [...added, ...shipped.flatMap((names) => toRows(names))];
		},
		/**
		 * The names with these IDs, in the same order, and `undefined` for an ID without a name. It
		 * reads the shipped names only for the ID of one, so a transaction for people's own names can
		 * leave that store out.
		 */
		get: async (database: MaalDatabase, ids: readonly string[]): Promise<(Row | undefined)[]> => {
			// Even an empty read waits for the names that are being written.
			if (ids.length === 0) return [];
			// Until a device from before version 3 has moved them, its shipped names are rows here too.
			const rows = await addedIn(database).bulkGet([...ids]);
			const missing = new Set(ids.filter((_, index) => rows[index] === undefined));
			const languages = [...missing].flatMap((id) => shippedAliasLanguage(id) ?? []);
			if (languages.length === 0) return rows;
			const shipped = new Map(
				(await readLanguages(database, languages))
					.flatMap((names) => toRows(names, missing))
					.map((row) => [row.id, row])
			);
			return ids.map((id, index) => rows[index] ?? shipped.get(id));
		}
	};
};

export const { read: readFoodAliases, get: getFoodAliases } = aliasReader<
	FoodAlias,
	ShippedFoodNames
>(
	(database) => database.foodAliases,
	(database) => database.foodNames,
	({ locales }, ids) => shippedFoodAliases(locales, ids)
);

export const { read: readUnitAliases, get: getUnitAliases } = aliasReader<
	UnitAlias,
	ShippedUnitNames
>(
	(database) => database.unitAliases,
	(database) => database.unitNames,
	({ rows }) => rows
);
