import { SvelteSet } from 'svelte/reactivity';

/** How many meals, or days of a month, are drawn between two moments in which the page can answer. */
const costPerTurn = 12;

/** A day or a week of a scrolling schedule, and how much there is to draw in it. Without any, it waits. */
interface Part {
	readonly key: string;
	readonly cost: number;
}

/**
 * Says which parts of a scrolling schedule are drawn. A schedule holds weeks beyond the screen, and
 * drawing them all in one go stops a slow computer for a second or more. So what is on screen is
 * drawn at once, and the rest follows a few parts at a time, the nearest first.
 *
 * `parts` are in the order of the schedule. Create it while a component initialises, because it
 * holds an effect.
 */
export class DrawInTurn {
	readonly #onScreen: () => ReadonlySet<string>;
	/** Parts that had their turn. They stay drawn when they scroll away. */
	readonly #drawn = new SvelteSet<string>();

	constructor(parts: () => readonly Part[], onScreen: () => ReadonlySet<string>) {
		this.#onScreen = onScreen;
		// Each turn changes `#drawn`, which starts the next one, until every part had its turn.
		$effect(() => {
			const visible = onScreen();
			const all = parts();
			const first = all.findIndex(({ key }) => visible.has(key));
			const waiting = all
				.map((part, index) => ({ ...part, distance: Math.abs(index - first) }))
				.filter(({ key, cost }) => cost > 0 && !this.#drawn.has(key))
				.toSorted((left, right) => left.distance - right.distance);
			if (waiting.length === 0) return;
			for (const { key } of waiting) if (visible.has(key)) this.#drawn.add(key);
			const turn = setTimeout(() => {
				let cost = 0;
				for (const part of waiting) {
					if (visible.has(part.key)) continue;
					if (cost >= costPerTurn) return;
					cost += part.cost;
					this.#drawn.add(part.key);
				}
			});
			return () => clearTimeout(turn);
		});
	}

	has(key: string): boolean {
		return this.#onScreen().has(key) || this.#drawn.has(key);
	}
}
