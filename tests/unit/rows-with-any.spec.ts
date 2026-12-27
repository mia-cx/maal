import 'fake-indexeddb/auto';

import Dexie from 'dexie';
import { expect, test } from 'vitest';

import { rowsWithAny } from '$lib/client/local/rows-with-any.js';

test.each([2, 200])('finds the rows for %i IDs next to a damaged one', async (count) => {
	const database = new Dexie(`rows-${crypto.randomUUID()}`);
	database.version(1).stores({ versions: '&id,recipeId' });
	const versions = database.table<{ id: string; recipeId: unknown }, string>('versions');
	const rows = Array.from({ length: 200 }, (_, index) => ({
		id: `version-${String(index).padStart(3, '0')}`,
		recipeId: `recipe-${index}`
	}));
	await versions.bulkPut([...rows, { id: 'damaged', recipeId: { toString: null } }]);

	const wanted = rows.slice(0, count);
	const found = await rowsWithAny(
		versions,
		'recipeId',
		wanted.map(({ recipeId }) => recipeId)
	);

	expect(found.toSorted((left, right) => (left.id < right.id ? -1 : 1))).toEqual(wanted);
	await database.delete();
});
