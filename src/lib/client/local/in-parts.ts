import Dexie from 'dexie';

import { nextTask } from '$lib/next-task.js';

/** How long work may keep the page from answering a tap or a key, in milliseconds. */
const PART_MS = 12;

/**
 * Like `items.map(change)`, for years of meals on a slow computer: it pauses every few milliseconds,
 * so the page can draw and answer in between.
 *
 * Inside a live query, read everything before you call this. Dexie doesn't follow what a query reads
 * after a pause. A database transaction ends as soon as it has to wait, so inside one this goes on
 * without a pause.
 */
export const mapInParts = async <A, B>(
	items: readonly A[],
	change: (item: A) => B
): Promise<B[]> => {
	const changed: B[] = [];
	let partEnds = performance.now() + PART_MS;
	for (const item of items) {
		if (performance.now() >= partEnds && !Dexie.currentTransaction) {
			await nextTask();
			partEnds = performance.now() + PART_MS;
		}
		changed.push(change(item));
	}
	return changed;
};
