import { stalenessThresholdMs } from '$lib/domain/household/staleness.js';
import type { SyncMutation } from '$lib/sync/contracts.js';

export interface WinningClock {
	readonly occurredAt: string;
	readonly originDeviceId: string;
	readonly mutationId: string;
}

/** When a change happened. One from a device whose clock runs ahead happened when it arrived. */
const happenedAt = (occurredAt: string, receivedAt: string | null): number =>
	Math.min(Date.parse(occurredAt), Date.parse(receivedAt ?? occurredAt));

/** How many milliseconds a change happened after the stored winner of a conflict group. */
export const timeSinceWinner = (
	incoming: { readonly occurredAt: string; readonly receivedAt: string },
	winner: { readonly winning_occurred_at: string; readonly winning_received_at: string | null }
): number =>
	happenedAt(incoming.occurredAt, incoming.receivedAt) -
	happenedAt(winner.winning_occurred_at, winner.winning_received_at);

/**
 * Whether a record made elsewhere replaces the stored one that it merges into (spec §8.2). At the same
 * time the stored one stays, unless it came from the same device: that sends its oldest change first.
 */
export const winsMerge = (
	incoming: Parameters<typeof timeSinceWinner>[0] & { readonly originDeviceId: string },
	winner: Parameters<typeof timeSinceWinner>[1] & { readonly winning_origin_device_id: string }
): boolean => {
	const later = timeSinceWinner(incoming, winner);
	return later === 0 ? incoming.originDeviceId === winner.winning_origin_device_id : later > 0;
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
