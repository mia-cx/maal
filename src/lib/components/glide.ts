import { prefersReducedMotion } from 'svelte/motion';

/** `--duration-quick`, `--duration-fast` and `--ease-smooth-out` from layout.css, for scripts. */
const quick = 150;
const fast = 250;
const smoothOut = 'cubic-bezier(0.22, 1, 0.36, 1)';

const glideId = 'glide';

/** The items of a list, and what comes after the list in the same form or box. */
const movedBy = (list: HTMLElement): Element[] => {
	const box = list.closest('form') ?? list.parentElement;
	const items = [...list.children];
	for (let above: Element = list; above !== box && above.parentElement; above = above.parentElement)
		for (let next = above.nextElementSibling; next; next = next.nextElementSibling)
			items.push(next);
	return items;
};

/** Where each item belongs, measured from the list, and how far a glide still holds it away from there. */
const placesAround = (list: HTMLElement) => {
	const origin = list.getBoundingClientRect();
	return new Map(
		movedBy(list).map((item) => {
			const box = item.getBoundingClientRect();
			const { m41, m42 } = new DOMMatrixReadOnly(getComputedStyle(item).transform);
			return [
				item,
				{
					x: box.left - origin.left - m41,
					y: box.top - origin.top - m42,
					awayX: m41,
					awayY: m42,
					onScreen: box.bottom > 0 && box.top < innerHeight
				}
			];
		})
	);
};

/**
 * Glides everything a list moves to its new place, the next time the list changes. With `leaving` it
 * goes on until those items are gone, because the database can remove them one by one. Returns how to
 * stop waiting.
 */
export const glide = (list: HTMLElement, leaving: readonly Element[] = []): (() => void) => {
	if (prefersReducedMotion.current) return () => undefined;
	let places = placesAround(list);
	const observer = new MutationObserver(() => {
		const before = places;
		places = placesAround(list);
		for (const [item, to] of places) {
			const from = before.get(item);
			if (!from || (from.x === to.x && from.y === to.y) || !(from.onScreen || to.onScreen))
				continue;
			for (const running of item.getAnimations()) if (running.id === glideId) running.cancel();
			const x = from.x - to.x + to.awayX;
			const y = from.y - to.y + to.awayY;
			// A card that wraps to the row before would fly across its neighbours, so it fades in there.
			const wraps = to.x > from.x;
			const start = wraps ? { opacity: 0 } : { transform: `translate(${x}px, ${y}px)` };
			item.animate([start, {}], {
				id: glideId,
				duration: fast,
				easing: smoothOut
			});
		}
		if (!leaving.some((item) => item.isConnected)) observer.disconnect();
	});
	observer.observe(list, { childList: true });
	return () => observer.disconnect();
};

const controlsIn = (item: Element) => [
	...item.querySelectorAll<HTMLElement>('button, input, textarea')
];

/**
 * Moves the focus out of items that are about to go, to the same control of the next one. A dialog
 * would send it to its first button. Returns how to give it back.
 */
const passFocusOn = (list: HTMLElement, leaving: readonly Element[]): (() => void) => {
	const focused = document.activeElement as HTMLElement | null;
	const owner = leaving.find((item) => item.contains(focused));
	if (!owner || !focused) return () => undefined;
	const items = [...list.children];
	const place = items.indexOf(owner);
	const stays = (item: Element) => !leaving.includes(item);
	const heir = items.slice(place).find(stays) ?? items.slice(0, place).findLast(stays);
	if (heir) controlsIn(heir)[controlsIn(owner).indexOf(focused)]?.focus({ preventScroll: true });
	return () => focused.focus({ preventScroll: true });
};

/** How long a removed item may stay in the list before it shows again, so none stays invisible. */
const patience = 3000;

const removals = new Set<Promise<void>>();

/** Waits for items that are still fading out, so nothing is saved with them. */
export const allGone = () => Promise.allSettled(removals);

const fadeAndRemove = async (
	list: HTMLElement,
	leaving: readonly Element[],
	remove: () => unknown
): Promise<void> => {
	const fades = leaving.map((item) =>
		item.animate({ opacity: 0 }, { duration: quick, easing: 'ease-out', fill: 'forwards' })
	);
	await Promise.all(fades.map(({ finished }) => finished));
	const stopGlide = glide(list, leaving);
	const returnFocus = passFocusOn(list, leaving);
	const comeBack = () => {
		stopGlide();
		for (const fade of fades) fade.cancel();
	};
	try {
		await remove();
	} catch (error) {
		comeBack();
		returnFocus();
		throw error;
	}
	setTimeout(comeBack, patience);
};

/**
 * Fades items out of a list, removes them, and closes the gap they leave. They come back when
 * `remove` fails.
 */
export const leave = async (...removal: Parameters<typeof fadeAndRemove>): Promise<void> => {
	const removed = fadeAndRemove(...removal);
	removals.add(removed);
	try {
		await removed;
	} finally {
		removals.delete(removed);
	}
};
