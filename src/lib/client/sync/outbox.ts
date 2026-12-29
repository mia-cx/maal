import type { MaalDatabase } from '$lib/client/local/database.js';
import type { OutboxRecord, OutboxStatus } from '$lib/client/local/records.js';
import type { ScopeKind } from '$lib/domain/contracts/primitives.js';
import {
	REFERENCE_MISSING,
	SyncTransportError,
	type MutationReceipt
} from '$lib/sync/contracts.js';

/** Most coalesced mutations one push request carries. */
export const PUSH_BATCH_SIZE = 50;

/**
 * Server error codes that blame the content of a request's mutations rather than the request as a
 * whole. Only these are worth splitting a batch over; anything else (a protocol mismatch after a
 * deploy, say) would fail every mutation alike and must leave the rows pending.
 */
const MUTATION_REJECTION_CODES: ReadonlySet<string> = new Set([
	'invalid_complete_aggregate',
	'invalid_household_aggregate',
	'body_too_large'
]);

/**
 * Whether the server never took what this refused row holds, so only this device has it. After any
 * other refusal the device takes the server's version.
 */
export const staysOnDevice = ({ rejectionCode = '' }: OutboxRecord): boolean =>
	MUTATION_REJECTION_CODES.has(rejectionCode) ||
	rejectionCode === 'backfill_payload_too_large' ||
	rejectionCode === REFERENCE_MISSING;

const utc = (date: Date): `${string}Z` => date.toISOString() as `${string}Z`;

export const retryDelay = (attempt: number): number =>
	Math.min(60_000, 1_000 * 2 ** Math.min(attempt, 6));

const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === 'object' && value !== null && !Array.isArray(value);

/** Reads one scope's outbox rows in the given statuses through the `[scopeKind+scopeId+status]` index. */
export const scopeOutbox = (
	database: MaalDatabase,
	scopeKind: ScopeKind,
	scopeId: string,
	statuses: readonly OutboxStatus[] = ['pending', 'sending']
): Promise<OutboxRecord[]> =>
	database.outbox
		.where('[scopeKind+scopeId+status]')
		.anyOf(statuses.map((status) => [scopeKind, scopeId, status]))
		.toArray();

/**
 * The rows whose auth slot can still send them. The others wait for their profile to sign in again,
 * and don't count until then. Needs `authSlots` in the surrounding transaction.
 */
export const syncableRows = async (
	database: MaalDatabase,
	rows: readonly OutboxRecord[]
): Promise<OutboxRecord[]> => {
	const slots = await database.authSlots.bulkGet([
		...new Set(rows.map(({ authSlotId }) => authSlotId))
	]);
	const live = new Set(
		slots.flatMap((slot) => (slot && slot.sessionState !== 'revoked' ? [slot.authSlotId] : []))
	);
	return rows.filter(({ authSlotId }) => live.has(authSlotId));
};

/** Oldest first: the order a scope's local intent happened in. */
export const byOccurrence = (left: OutboxRecord, right: OutboxRecord): number =>
	Date.parse(left.occurredAt) - Date.parse(right.occurredAt) ||
	left.mutationId.localeCompare(right.mutationId);

const recordKey = ({ entityKind, aggregateId }: OutboxRecord): string =>
	`${entityKind}\u0000${aggregateId}`;

/**
 * The rows of every record that has one due, oldest first. A record's changes go together: an edit
 * that waits would otherwise arrive after a newer one, and be refused as too old.
 */
export const dueRecords = (rows: readonly OutboxRecord[], now: Date): OutboxRecord[] => {
	const due = new Set(
		rows.filter((row) => Date.parse(row.nextAttemptAt) <= now.getTime()).map(recordKey)
	);
	return rows.filter((row) => due.has(recordKey(row))).toSorted(byOccurrence);
};

/** The conflict group that carries `deletedAt` for an entity with these groups. */
export const deletionGroupFor = (groups: readonly string[]): string =>
	groups.includes('deletion') ? 'deletion' : groups[0]!;

/** The current local record an outbox row would be sent with. */
export interface OutboxAggregate {
	readonly aggregate: Record<string, unknown> & { readonly deletedAt: string | null };
	readonly deletionGroup: string;
}

/** One mutation to send, standing for its host row and every earlier row it supersedes. */
export interface CoalescedMutation {
	readonly host: OutboxRecord;
	/** Earlier rows whose every change the host already carries. They take the host's receipt. */
	readonly folded: readonly OutboxRecord[];
	readonly conflictGroups: readonly [string, ...string[]];
	readonly operation: 'upsert' | 'delete';
	readonly aggregate: Record<string, unknown>;
}

const ownedGroups = (row: OutboxRecord, aggregate: Record<string, unknown>): string[] => {
	if (Array.isArray(row.backfillConflictGroups)) {
		return row.backfillConflictGroups.filter((group): group is string => typeof group === 'string');
	}
	const clocks = aggregate.conflictClocks;
	if (!isRecord(clocks)) return [];
	return Object.entries(clocks)
		.filter(([, clock]) => isRecord(clock) && clock.mutationId === row.mutationId)
		.map(([group]) => group);
};

/**
 * Turns a scope's pending rows into mutations that match the current local record.
 *
 * Every row of an aggregate is sent with the same current record, so a row must only claim the
 * conflict groups whose clock it still owns. A row that owns none was overwritten by a later local
 * write and folds into the next row sent for that aggregate; so does every earlier row of a purged
 * record, which has no fields left to send. Only a mutation that owns the group carrying `deletedAt`
 * may say `delete`: an earlier edit of a since-trashed record goes up as the edit it was, ahead of
 * the deletion, so the server's operation/`deletedAt` check passes and no edit is lost on restore.
 *
 * `load` receives each aggregate's newest row. Stop hydrating once later groups cannot enter the
 * outgoing batch; earlier folded candidates must still be inspected to preserve occurrence order.
 * Keep the cache for one drain so unsent candidates are not rehydrated in every batch. A newer local
 * mutation changes the cache key and reloads the aggregate. `load` returns null for a damaged record:
 * its rows are left out and stay pending, so they upload once an app version can read the record.
 */
export const coalesceOutbox = async (
	rows: readonly OutboxRecord[],
	load: (newest: OutboxRecord) => Promise<OutboxAggregate | null>,
	aggregates: Map<string, OutboxAggregate>,
	limit = PUSH_BATCH_SIZE
): Promise<CoalescedMutation[]> => {
	const ordered = rows.toSorted(byOccurrence);
	const byAggregate = Map.groupBy(ordered, recordKey);
	let planned: CoalescedMutation[] = [];
	for (const group of byAggregate.values()) {
		if (planned.length >= limit && byOccurrence(group[0]!, planned.at(-1)!.host) > 0) break;
		const newest = group.at(-1)!;
		const loaded = aggregates.get(newest.mutationId) ?? (await load(newest));
		if (loaded === null) continue;
		aggregates.set(newest.mutationId, loaded);
		const { aggregate, deletionGroup } = loaded;
		const purged = 'purgedAt' in aggregate;
		// The server already has the deletion when none of these rows carries it. An edit that waited
		// until then changes the deleted record, and doesn't bring it back.
		const isGone = !group.some((row) => ownedGroups(row, aggregate).includes(deletionGroup));
		let folded: OutboxRecord[] = [];
		for (const [index, row] of group.entries()) {
			const owned = ownedGroups(row, aggregate);
			if (index < group.length - 1 && (purged || owned.length === 0)) {
				folded.push(row);
				continue;
			}
			const conflictGroups = (owned.length > 0 ? owned : [row.conflictGroup]) as [
				string,
				...string[]
			];
			const ownsDeletion = purged || isGone || conflictGroups.includes(deletionGroup);
			planned.push({
				host: row,
				folded,
				conflictGroups,
				operation: ownsDeletion && aggregate.deletedAt !== null ? 'delete' : 'upsert',
				aggregate:
					ownsDeletion || aggregate.deletedAt === null
						? aggregate
						: { ...aggregate, deletedAt: null }
			});
			folded = [];
		}
		planned = planned
			.toSorted((left, right) => byOccurrence(left.host, right.host))
			.slice(0, limit);
	}
	return planned;
};

/** Every row a coalesced mutation answers for. */
export const coveredRows = (planned: readonly CoalescedMutation[]): OutboxRecord[] =>
	planned.flatMap(({ host, folded }) => [host, ...folded]);

/** The server's receipts, copied onto the folded rows each one also answers for. */
export const expandReceipts = (
	planned: readonly CoalescedMutation[],
	receipts: readonly MutationReceipt[]
): MutationReceipt[] => {
	const byMutation = new Map(receipts.map((receipt) => [receipt.mutationId, receipt]));
	return planned.flatMap(({ host, folded }) => {
		const receipt = byMutation.get(host.mutationId);
		if (!receipt) return [];
		return [receipt, ...folded.map(({ mutationId }) => ({ ...receipt, mutationId }))];
	});
};

/** One push batch: what committed, and the first rejection code to show on the scope. */
export interface PushOutcome {
	readonly committedThrough: number | null;
	readonly rejectionCode: string | null;
}

/** The first rejection among receipts, for the scope's `lastErrorCode`. */
export const firstRejectionCode = (receipts: readonly MutationReceipt[]): string | null =>
	receipts.flatMap((receipt) => ('errorCode' in receipt ? [receipt.errorCode] : []))[0] ?? null;

export interface IsolatedPush {
	readonly receipts: readonly MutationReceipt[];
	/** The highest through-sequence of any request that committed, or null when none did. */
	readonly committedThrough: number | null;
}

/**
 * Sends mutations in one request. When the server refuses the whole request for the content of a
 * mutation, the batch is halved until the refused mutation stands alone; it then gets a local
 * `rejected` receipt carrying the server's code, and the rest still commit.
 */
export const pushIsolatingRejections = async <M extends { readonly mutationId: string }>(
	mutations: readonly M[],
	push: (
		batch: readonly M[]
	) => Promise<{ readonly receipts: readonly MutationReceipt[]; readonly committedThrough: number }>
): Promise<IsolatedPush> => {
	try {
		return await push(mutations);
	} catch (error) {
		if (
			!(error instanceof SyncTransportError) ||
			error.retryable ||
			!MUTATION_REJECTION_CODES.has(error.code)
		) {
			throw error;
		}
		if (mutations.length === 1) {
			return {
				receipts: [
					{
						mutationId: mutations[0]!.mutationId,
						status: 'rejected',
						sequence: null,
						resultingRevision: null,
						errorCode: error.code
					}
				],
				committedThrough: null
			};
		}
		const middle = Math.ceil(mutations.length / 2);
		const first = await pushIsolatingRejections(mutations.slice(0, middle), push);
		const second = await pushIsolatingRejections(mutations.slice(middle), push);
		const committed = [first.committedThrough, second.committedThrough].filter(
			(sequence): sequence is number => sequence !== null
		);
		return {
			receipts: [...first.receipts, ...second.receipts],
			committedThrough: committed.length > 0 ? Math.max(...committed) : null
		};
	}
};

export const markSending = async (
	database: MaalDatabase,
	rows: readonly OutboxRecord[]
): Promise<void> => {
	await database.transaction('rw', database.outbox, async () => {
		for (const row of rows) await database.outbox.update(row.mutationId, { status: 'sending' });
	});
};

/** Puts rows back to `pending` with exponential backoff; backfill rows wait at least `backfillIntervalMs`. */
export const requeue = async (
	database: MaalDatabase,
	rows: readonly OutboxRecord[],
	now: Date,
	backfillIntervalMs: number
): Promise<void> => {
	await database.transaction('rw', database.outbox, async () => {
		for (const row of rows) {
			const attempts = row.attempts + 1;
			const delay =
				row.backfill === true
					? Math.max(backfillIntervalMs, retryDelay(attempts))
					: retryDelay(attempts);
			await database.outbox.update(row.mutationId, {
				status: 'pending',
				attempts,
				nextAttemptAt: utc(new Date(now.getTime() + delay))
			});
		}
	});
};

/**
 * How often a record that names something the server doesn't have is sent before its refusal counts
 * (spec §8.6). The pauses in between double, so that takes a bit over an hour.
 */
export const MISSING_REFERENCE_TRIES = 12;

const isMissingReference = (receipt: MutationReceipt): boolean =>
	'errorCode' in receipt && receipt.errorCode === REFERENCE_MISSING;

/**
 * Whether this is a check-in on a meal that this device still has to send. The meal can wait for its
 * recipe as long as it takes, and the check-in with it.
 */
const waitsForOwnMeal = async (database: MaalDatabase, row: OutboxRecord): Promise<boolean> => {
	if (row.entityKind !== 'meal_check_in') return false;
	const checkIn = row.snapshot ?? (await database.mealCheckIns.get(row.aggregateId));
	const mealId = isRecord(checkIn) ? checkIn.mealId : null;
	if (typeof mealId !== 'string' || !(await database.meals.get(mealId))) return false;
	const sent = await database.outbox
		.where('aggregateId')
		.equals(mealId)
		.filter(({ entityKind }) => entityKind === 'meal')
		.toArray();
	if (sent.length > 0) {
		return sent.some(({ status }) => status === 'pending' || status === 'sending');
	}
	// It has no change of its own, such as after an import, so it goes with the backfill.
	const backfill = await database.backfillCheckpoints.get([row.scopeKind, row.scopeId, 'meal']);
	return backfill?.state !== 'complete';
};

/** The server's answers to what was sent. */
export interface Answers {
	/** The receipts that count. */
	readonly final: readonly MutationReceipt[];
	/** How often the server missed something, for each row that is sent again because of it. */
	readonly misses: ReadonlyMap<string, number>;
}

/** Sorts out the refusals that don't count yet: what the server misses can still arrive. */
export const readAnswers = async (
	database: MaalDatabase,
	sent: readonly OutboxRecord[],
	receipts: readonly MutationReceipt[]
): Promise<Answers> => {
	const missing = new Set(receipts.filter(isMissingReference).map(({ mutationId }) => mutationId));
	const refused = sent.filter(({ mutationId }) => missing.has(mutationId));
	const misses = new Map<string, number>();
	// The changes of one record count together, and a new one starts again.
	for (const rows of Map.groupBy(refused, recordKey).values()) {
		const before = Math.min(...rows.map((row) => row.missing ?? 0));
		const count = (await waitsForOwnMeal(database, rows.at(-1)!)) ? before : before + 1;
		if (count >= MISSING_REFERENCE_TRIES) continue;
		for (const { mutationId } of rows) misses.set(mutationId, count);
	}
	return { final: receipts.filter(({ mutationId }) => !misses.has(mutationId)), misses };
};

/**
 * Requeues the sent rows that got no final receipt, so a short server answer can never leave a row
 * `sending` and selected again in the same drain. In a backfill, `backfillWaiting` lets the records
 * after them go first.
 */
export const requeueUnanswered = async (
	database: MaalDatabase,
	sent: readonly OutboxRecord[],
	{ final, misses }: Answers,
	now: Date,
	backfillIntervalMs: number
): Promise<void> => {
	const answered = new Set(final.map(({ mutationId }) => mutationId));
	const unanswered = sent.filter(({ mutationId }) => !answered.has(mutationId));
	if (unanswered.length === 0) return;
	await requeue(database, unanswered, now, backfillIntervalMs);
	for (const { mutationId, backfill } of unanswered) {
		if (backfill === true) await database.outbox.update(mutationId, { backfillWaiting: true });
		const missing = misses.get(mutationId);
		// Without a miss that counts, the usual pause is right.
		if (!missing) continue;
		const pause = Math.max(backfill === true ? backfillIntervalMs : 0, 1_000 * 2 ** missing);
		await database.outbox.update(mutationId, {
			missing,
			nextAttemptAt: utc(new Date(now.getTime() + pause))
		});
	}
};

const acknowledgedOrder = (left: OutboxRecord, right: OutboxRecord): number =>
	Number(right.acknowledgedSequence ?? -1) - Number(left.acknowledgedSequence ?? -1) ||
	byOccurrence(right, left);

/**
 * Keeps one acknowledged row per aggregate, the newest, without its payload or snapshots. That row
 * is the device's record that the server has the aggregate: bootstrap manifests, recipe retention
 * and archive import read it. Older acknowledged rows add nothing. Call inside a transaction that
 * includes the outbox.
 */
export const pruneAcknowledgedOutbox = async (
	database: MaalDatabase,
	acknowledged: readonly OutboxRecord[]
): Promise<void> => {
	const aggregates = new Map(
		acknowledged.map((row) => [
			`${row.scopeKind}\u0000${row.scopeId}\u0000${row.entityKind}\u0000${row.aggregateId}`,
			row
		])
	);
	for (const { scopeKind, scopeId, entityKind, aggregateId } of aggregates.values()) {
		const rows = await database.outbox
			.where('aggregateId')
			.equals(aggregateId)
			.filter(
				(row) =>
					row.status === 'acknowledged' &&
					row.scopeKind === scopeKind &&
					row.scopeId === scopeId &&
					row.entityKind === entityKind
			)
			.toArray();
		const [newest, ...older] = rows.toSorted(acknowledgedOrder);
		if (!newest) continue;
		await database.outbox.bulkDelete(older.map(({ mutationId }) => mutationId));
		await database.outbox.update(newest.mutationId, {
			payload: null,
			snapshot: undefined,
			authoritativeSnapshot: undefined
		});
	}
};

/** The fields of a pulled or bootstrapped change that say what the server committed. */
export interface CommittedChange {
	readonly sequence: number;
	readonly mutationId: string;
	readonly originDeviceId: string;
	readonly entityKind: string;
	readonly entityId: string;
	readonly conflictGroups: readonly [string, ...string[]];
	readonly operation: 'upsert' | 'delete';
	readonly occurredAt: string;
}

/** The auth slot and scope a coordinator applies server changes for. */
export interface OutboxScope {
	readonly authSlotId: string;
	readonly scopeKind: ScopeKind;
	readonly scopeId: string;
}

/**
 * Records changes received from the server as acknowledged rows, so a record this device got by pull
 * or bootstrap counts as server-known exactly like one it pushed: its absence from a later snapshot
 * deletes it, and backfill never re-uploads it. A change whose mutation already has a row (this
 * device's own push) adds nothing. Call inside a transaction that includes the outbox.
 */
export const recordServerChanges = async (
	database: MaalDatabase,
	scope: OutboxScope,
	changes: readonly CommittedChange[],
	now: Date
): Promise<void> => {
	const existing = await database.outbox.bulkGet(changes.map(({ mutationId }) => mutationId));
	const markers = changes
		.filter((_, index) => existing[index] === undefined)
		.map((change): OutboxRecord => ({
			mutationId: change.mutationId,
			authSlotId: scope.authSlotId,
			scopeKind: scope.scopeKind,
			scopeId: scope.scopeId,
			status: 'acknowledged',
			occurredAt: change.occurredAt as `${string}Z`,
			aggregateId: change.entityId,
			entityKind: change.entityKind,
			conflictGroup: change.conflictGroups[0],
			operation: change.operation,
			originDeviceId: change.originDeviceId,
			payload: null,
			nextAttemptAt: change.occurredAt as `${string}Z`,
			attempts: 0,
			acknowledgedSequence: change.sequence,
			acknowledgedAt: utc(now)
		}));
	if (markers.length === 0) return;
	await database.outbox.bulkPut(markers);
	await pruneAcknowledgedOutbox(database, markers);
};
