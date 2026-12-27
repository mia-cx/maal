import type { Table } from 'dexie';

/** From here on, a search that stops at each ID is slower than reading the whole table. */
const MANY_IDS = 100;

/** The rows whose `field`, which has an index, holds one of `ids`. Quick for years of meals too. */
export const rowsWithAny = async <Row extends object>(
	table: Table<Row, string>,
	field: keyof Row & string,
	ids: Iterable<string>
): Promise<Row[]> => {
	const wanted = new Set(ids);
	if (wanted.size === 0) return [];
	if (wanted.size < MANY_IDS) {
		return table
			.where(field)
			.anyOf([...wanted])
			.toArray();
	}
	return (await table.toArray()).filter((row) => wanted.has(String(row[field])));
};
