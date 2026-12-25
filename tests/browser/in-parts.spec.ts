import Dexie, { liveQuery, type Table } from 'dexie';
import { afterEach, expect, test, vi } from 'vitest';

import { mapInParts } from '$lib/client/local/in-parts.js';

let database: Dexie & { names: Table<{ id: number; name: string }, number> };

afterEach(async () => {
	database.close();
	await Dexie.delete(database.name);
});

/** Takes long enough for several pauses. */
const slowly = (value: number): number => {
	const end = performance.now() + 5;
	while (performance.now() < end);
	return value;
};

test('a live query still follows what it reads after a pause', async () => {
	database = new Dexie('in-parts') as typeof database;
	database.version(1).stores({ names: '&id' });
	await database.names.add({ id: 1, name: 'before' });
	const items = Array.from({ length: 40 }, (_, index) => index);
	let drew = false;
	const seen: string[] = [];
	const subscription = liveQuery(async () => {
		let frame = false;
		requestAnimationFrame(() => (frame = true));
		await mapInParts(items, slowly);
		drew ||= frame;
		return (await database.names.get(1))!.name;
	}).subscribe((name) => seen.push(name));

	await vi.waitFor(() => expect(seen).toEqual(['before']));
	expect(drew, 'the page drew during the work').toBe(true);
	await database.names.put({ id: 1, name: 'after' });
	await vi.waitFor(() => expect(seen).toEqual(['before', 'after']));
	subscription.unsubscribe();
});

test('work inside a transaction does not end it', async () => {
	database = new Dexie('in-parts') as typeof database;
	database.version(1).stores({ names: '&id' });
	await database.transaction('rw', database.names, async () => {
		await database.names.add({ id: 1, name: 'first' });
		await mapInParts([1, 2, 3, 4, 5, 6, 7, 8], slowly);
		await database.names.add({ id: 2, name: 'second' });
	});
	expect(await database.names.count()).toBe(2);
});
