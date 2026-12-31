import { SvelteMap } from 'svelte/reactivity';

import {
	buyRow,
	chooseForRow,
	isChosenFor,
	nowUtc,
	saveGroceries,
	unbuyRow,
	unchangedSince,
	type GroceryChange,
	type GroceryCommandContext
} from '$lib/client/groceries/commands.js';
import type { MaalDatabase } from '$lib/client/local/database.js';
import type { GroceryRow, GroceryStatus } from '$lib/domain/groceries/list.js';

export type GroceryAction = 'buy' | 'unbuy' | 'home' | 'list' | 'removed';

/** What a row becomes at once, before the device has saved anything. */
const becomes: Record<GroceryAction, GroceryStatus> = {
	buy: 'bought',
	unbuy: 'list',
	home: 'home',
	list: 'list',
	removed: 'removed'
};

/** By then the list has read what was saved, also on a slow computer. */
const LIST_READS_WITHIN_MS = 2_000;

interface LastAction {
	readonly action: GroceryAction;
	readonly from: GroceryStatus;
	readonly takeBack: readonly GroceryChange[];
	readonly savedAt: ReturnType<typeof nowUtc>;
}

/** Whether `action` only takes back the last one, so everything can be as it was before. */
const reverses = (action: GroceryAction, last: LastAction): boolean =>
	(action === 'buy' && last.action === 'unbuy') ||
	(action === 'unbuy' && last.action === 'buy') ||
	// After "Yes" to a question, the food goes on the list instead of being asked about again.
	(action === 'list' &&
		(last.action === 'home' || last.action === 'removed') &&
		last.from !== 'question');

/** The row as it is after a tap, so the next tap can follow before the list is read again. */
const afterTap = (row: GroceryRow, action: GroceryAction): GroceryRow => ({
	...row,
	status: becomes[action],
	needs:
		action === 'list'
			? row.needs.map((need) =>
					isChosenFor(row, need) ? { ...need, status: 'list', toBuy: need.unbought } : need
				)
			: row.needs
});

type Rows = readonly GroceryRow[];
const has = (rows: Rows, key: string): boolean => rows.some((row) => row.key === key);

/**
 * What people tap on the list. A tap shows at once and is saved behind it, one after the other, so
 * someone can tick faster than a slow phone can write.
 */
export class GroceryActions {
	/** Rows as they are after a tap, until the list has read them again. */
	readonly #shown = new SvelteMap<string, GroceryRow>();
	/** How many taps on each row are not saved yet. */
	readonly #waiting = new SvelteMap<string, number>();
	readonly #last = new SvelteMap<string, LastAction>();
	#queue: Promise<void> = Promise.resolve();
	readonly #open: () => Promise<{ database: MaalDatabase; context: GroceryCommandContext }>;
	readonly #rows: () => Rows | null;
	readonly #onfailed: (cause: unknown) => void;

	constructor(
		open: () => Promise<{ database: MaalDatabase; context: GroceryCommandContext }>,
		/** The rows as the device has them now. */
		rows: () => Rows | null,
		onfailed: (cause: unknown) => void
	) {
		this.#open = open;
		this.#rows = rows;
		this.#onfailed = onfailed;
	}

	/**
	 * The rows with what was tapped since they were read. A row that is gone because of a tap stays, so
	 * it can come back in one tap.
	 */
	withTaps(rows: Rows): GroceryRow[] {
		return [
			...rows.map((row) => this.#shown.get(row.key) ?? row),
			...[...this.#shown.values()].filter(({ key, isSpare }) => !isSpare && !has(rows, key))
		];
	}

	/** Call it when the list has read the device again. What was saved by then speaks for itself. */
	settle(): void {
		const rows = this.#rows();
		if (rows === null) return;
		for (const key of [...this.#shown.keys()]) {
			if (!this.#waiting.has(key) && has(rows, key)) this.#shown.delete(key);
		}
	}

	run(row: GroceryRow, action: GroceryAction): Promise<void> {
		const { key } = row;
		this.#shown.set(key, afterTap(row, action));
		this.#waiting.set(key, (this.#waiting.get(key) ?? 0) + 1);
		// Now, because someone can open another household before it is this tap's turn.
		const opening = this.#open();
		this.#queue = Promise.allSettled([opening, this.#queue]).then(async () => {
			try {
				const { database, context: person } = await opening;
				// Every record of one tap has the same time, which is how `unbuyRow` knows them again.
				const context = { ...person, occurredAt: nowUtc() };
				const last = this.#last.get(key);
				const reversed = last && reverses(action, last) ? last : null;
				// What a housemate changed since stays as they left it.
				const back = reversed
					? await unchangedSince(database, reversed.takeBack, reversed.savedAt)
					: [];
				const isWhole = reversed !== null && back.length === reversed.takeBack.length;
				const changes =
					isWhole || (reversed && action === 'unbuy')
						? back
						: action === 'buy'
							? await buyRow(database, context, row)
							: action === 'unbuy'
								? await unbuyRow(database, context, row)
								: [
										...back.filter(({ kind }) => kind !== 'groceryMark'),
										...(await chooseForRow(database, context, row, action))
									];
				const takeBack = await saveGroceries(database, context, changes);
				const { occurredAt: savedAt } = context;
				if (takeBack.length === 0) this.#last.delete(key);
				else this.#last.set(key, { action, from: row.status, takeBack, savedAt });
			} catch (cause) {
				this.#shown.delete(key);
				this.#onfailed(cause);
			} finally {
				const waiting = this.#waiting.get(key)! - 1;
				if (waiting === 0) this.#waiting.delete(key);
				else this.#waiting.set(key, waiting);
				// The list can have read the change before this knew it was saved.
				setTimeout(() => this.settle(), LIST_READS_WITHIN_MS);
			}
		});
		return this.#queue;
	}
}
