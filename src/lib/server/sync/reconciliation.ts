import { stalenessThresholdMs } from '$lib/domain/household/staleness.js';
import type { SyncMutation } from '$lib/sync/contracts.js';

export interface WinningClock {
	readonly occurredAt: string;
	readonly originDeviceId: string;
	readonly mutationId: string;
}

/**
 * How many milliseconds after the stored winner of a conflict group `occurredAt` is. A winner from a
 * device whose clock runs ahead counts from when it arrived, or nobody could change it until then.
 */
export const timeSinceWinner = (
	occurredAt: string,
	winner: { readonly winning_occurred_at: string; readonly winning_received_at: string | null }
): number => {
	const happened = Date.parse(winner.winning_occurred_at);
	const received = Date.parse(winner.winning_received_at ?? winner.winning_occurred_at);
	return Date.parse(occurredAt) - Math.min(happened, received);
};

/**
 * Whether a backfilled contender beats the stored winner of one conflict group. Event times further
 * apart than the audience's staleness threshold resolve by `occurredAt`; closer ones are possible
 * clock skew, so the next D1 commit wins.
 */
export const incomingWinsHistoricalConflict = (
	current: WinningClock | null,
	incoming: Pick<SyncMutation, 'occurredAt' | 'originDeviceId' | 'mutationId'>,
	stalenessThresholdMinutes: number
): boolean => {
	if (current === null) return true;
	const delta = Date.parse(incoming.occurredAt) - Date.parse(current.occurredAt);
	if (Math.abs(delta) > stalenessThresholdMs(stalenessThresholdMinutes)) return delta > 0;
	// Inside the skew window, the next D1 commit wins. This is deliberately not a client-clock tie-break.
	return true;
};
