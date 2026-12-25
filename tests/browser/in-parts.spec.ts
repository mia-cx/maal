import Dexie, { type Table } from 'dexie';
import { expect, test } from 'vitest';

import { mapInParts } from '$lib/client/local/in-parts.js';

const items = Array.from({ length: 40 }, (_, index) => index);

const slowly = (value: number): number => {
	const end = performance.now() + 5;
	while (performance.now() < end);
	return value * 2;
};

test('the page draws while a long list is worked through', async () => {
	let drew = false;
	requestAnimationFrame(() => (drew = true));
	let drewDuringWork = false;
	// Seconds of work, which gets quick once the page drew. So a busy machine has time to draw too.
	const many = Array.from({ length: 1_000 }, (_, index) => index);
	const doubled = await mapInParts(many, (value) => {
		drewDuringWork ||= drew;
		return drew ? value * 2 : slowly(value);
	});
	expect(drewDuringWork).toBe(true);
	expect(doubled).toEqual(many.map((value) => value * 2));
});

test('work inside a database transaction does not end it', async () => {
	const database = new Dexie('in-parts') as Dexie & { names: Table<{ id: number }, number> };
	database.version(1).stores({ names: '&id' });
	try {
		await database.transaction('rw', database.names, async () => {
			await database.names.add({ id: 1 });
			await mapInParts(items, slowly);
			await database.names.add({ id: 2 });
		});
		expect(await database.names.count()).toBe(2);
	} finally {
		await database.delete();
	}
});
