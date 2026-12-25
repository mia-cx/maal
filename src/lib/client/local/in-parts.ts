import Dexie from 'dexie';

/** How long work may keep the page from answering a tap or a key, in milliseconds. */
const PART_MS = 12;

const pause = (): Promise<void> =>
	// `setTimeout` waits a second each time in a hidden tab, so it is only for browsers without the other.
	typeof scheduler !== 'undefined' && 'yield' in scheduler
		? scheduler.yield()
		: new Promise((resolve) => setTimeout(resolve));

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
			await pause();
			partEnds = performance.now() + PART_MS;
		}
		changed.push(change(item));
	}
	return changed;
};
