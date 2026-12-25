/** `high` can't wait: data doesn't save, or something just failed. `low` can: a new version is ready. */
export type NoticeUrgency = 'high' | 'normal' | 'low';

/** A notice that waits its turn. Both fields may change while it waits. */
export type WaitingNotice = {
	readonly urgency: NoticeUrgency;
	/** How many things it has to say, one after the other. */
	readonly count: number;
};

const order: readonly NoticeUrgency[] = ['high', 'normal', 'low'];

/** All notices stand in one line, so the screen shows one at a time. */
class NoticeLine {
	#waiting = $state.raw<readonly WaitingNotice[]>([]);

	/** The most urgent one, and of those the one that came first. */
	readonly first = $derived(
		order
			.map((urgency) => this.#waiting.find((notice) => notice.urgency === urgency))
			.find((notice) => notice !== undefined)
	);
	readonly count = $derived(this.#waiting.reduce((sum, { count }) => sum + count, 0));

	/** Returns the way out of the line. */
	join(notice: WaitingNotice): () => void {
		this.#waiting = [...this.#waiting, notice];
		return () => (this.#waiting = this.#waiting.filter((other) => other !== notice));
	}
}

export const noticeLine = new NoticeLine();
