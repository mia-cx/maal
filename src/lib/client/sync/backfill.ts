import { Either, Schema } from 'effect';

import type { MaalDatabase } from '$lib/client/local/database.js';
import type { OutboxRecord } from '$lib/client/local/records.js';
import type { ScopeKind } from '$lib/domain/contracts/primitives.js';

import { scopeOutbox } from './outbox.js';

/** One backfill batch per device in this window, across the user scope and every household. */
export const DEVICE_BACKFILL_INTERVAL_MS = 30_000;

const BUDGET_KEY = 'backfillBudget';
const WAITERS_KEY = 'backfillWaiters';

interface BackfillWaiter {
	scope: string;
	lastSeenAt: number;
}

/**
 * Claims the device's backfill slot. Every scope's coordinator shares it, so a device sends at most
 * one batch (25 aggregates, 256 KiB) per interval however many households it syncs. The claim lives in
 * Dexie, so tabs share it too. Waiting scopes take turns; inactive waiters expire after two retries.
 */
export const claimBackfillSlot = (
	database: MaalDatabase,
	scopeKind: ScopeKind,
	scopeId: string,
	now: Date
): Promise<boolean> =>
	database.transaction('rw', database.meta, async () => {
		const scope = `${scopeKind}\u0000${scopeId}`;
		const timestamp = now.getTime();
		const stored = await database.meta.get(WAITERS_KEY);
		const waiters = ((stored?.value ?? []) as BackfillWaiter[]).filter(
			(waiter) => timestamp - waiter.lastSeenAt < 2 * DEVICE_BACKFILL_INTERVAL_MS
		);
		const waiter = waiters.find((waiter) => waiter.scope === scope);
		if (waiter) waiter.lastSeenAt = timestamp;
		else waiters.push({ scope, lastSeenAt: timestamp });
		const claimed = await database.meta.get(BUDGET_KEY);
		const last = typeof claimed?.value === 'string' ? Date.parse(claimed.value) : Number.NaN;
		const at = now.toISOString() as `${string}Z`;
		const available =
			!(timestamp - last < DEVICE_BACKFILL_INTERVAL_MS) && waiters[0].scope === scope;
		if (available) {
			waiters.shift();
			await database.meta.put({ key: BUDGET_KEY, value: at, updatedAt: at });
		}
		await database.meta.put({ key: WAITERS_KEY, value: waiters, updatedAt: at });
		return available;
	});

/** The change that last wrote a conflict group of a record, or undefined. */
const writerOf = (record: unknown, group: string): string | undefined =>
	(record as { conflictClocks?: Record<string, { mutationId?: string }> } | undefined)
		?.conflictClocks?.[group]?.mutationId;

/**
 * The backfill rows as they have to go up now. A row carries the record as it was, and can wait long.
 * What someone changed here since has a change of its own, so the row leaves those groups to it, and
 * takes the record as it is now for the others. It is dropped when nothing is left, or when the record
 * was deleted since. What came from another device never replaces a row: the server compares those.
 */
export const currentBackfillRows = async (
	database: MaalDatabase,
	rows: readonly OutboxRecord[],
	descriptors: Readonly<Record<string, { store: string; schema: Schema.Schema.AnyNoContext }>>
): Promise<OutboxRecord[]> => {
	const current: OutboxRecord[] = [];
	for (const row of rows) {
		const { store, schema } = descriptors[row.entityKind]!;
		const table = database.table<Record<string, unknown>, string>(store);
		const record = await table.get(row.aggregateId);
		const others = await database.outbox
			.where('aggregateId')
			.equals(row.aggregateId)
			.filter(
				({ mutationId, scopeId, entityKind }) =>
					mutationId !== row.mutationId && scopeId === row.scopeId && entityKind === row.entityKind
			)
			.toArray();
		const deletedElsewhere = others.some(
			({ status, operation, occurredAt }) =>
				status === 'acknowledged' &&
				operation === 'delete' &&
				Date.parse(occurredAt) >= Date.parse(row.occurredAt)
		);
		const isDeleted = deletedElsewhere || typeof record?.deletedAt === 'string';
		if (row.operation === 'upsert' && isDeleted) {
			await database.transaction('rw', database.outbox, table, async () => {
				await database.outbox.delete(row.mutationId);
				// The pull left the record alone while this row waited. A change that still waits does too.
				const isFree = !others.some(({ status }) => status === 'pending' || status === 'sending');
				if (isFree && record?.deletedAt === null && row.authoritativeSnapshot !== undefined) {
					await table.put(row.authoritativeSnapshot as Record<string, unknown>);
				}
			});
			continue;
		}
		// A record that gave its place to another one, or that is damaged here, goes as it was.
		if (record === undefined || Either.isLeft(Schema.decodeUnknownEither(schema)(record))) {
			current.push(row);
			continue;
		}
		const groups = (row.backfillConflictGroups as readonly string[]).filter(
			(group) => writerOf(record, group) === writerOf(row.snapshot, group)
		);
		if (groups.length === 0) {
			await database.outbox.delete(row.mutationId);
			continue;
		}
		current.push({
			...row,
			snapshot: record,
			operation: record.deletedAt === null ? 'upsert' : 'delete',
			backfillConflictGroups: groups
		});
	}
	return current;
};

/**
 * The first of these rows that fit in one request, and always at least one. Rows that wait can come
 * from different batches, so together they can be more than the server takes.
 */
export const rowsForOneRequest = (
	rows: readonly OutboxRecord[],
	maxRows: number,
	maxBytes: number
): OutboxRecord[] => {
	let bytes = 0;
	const end = rows.findIndex(({ snapshot }, index) => {
		bytes += new TextEncoder().encode(JSON.stringify(snapshot)).byteLength;
		return index > 0 && (index >= maxRows || bytes > maxBytes);
	});
	return rows.slice(0, end === -1 ? undefined : end);
};

/**
 * Sort key for a meal's place in backfill: upcoming meals soonest first, then past meals most recent
 * first, then undated ones. Recipes referenced by a meal borrow its key.
 */
export const mealPriorityKey = (date: unknown, id: string, now: Date): string => {
	if (typeof date !== 'string') return `4:${id}`;
	const today = now.toISOString().slice(0, 10);
	if (date >= today) return `0:${date}:${id}`;
	const inverse = String(9_999_999_999_999 - Date.parse(`${date}T00:00:00.000Z`)).padStart(13, '0');
	return `1:${inverse}:${id}`;
};

/**
 * Aggregates backfill must skip: the server already has them (an acknowledged row, pushed or received),
 * a push is still carrying them, or an earlier attempt was refused or quarantined — a quarantined edit
 * belongs to a revoked member and must never ride another member's credentials. Only
 * never-acknowledged records with no outcome yet stay eligible.
 */
export const backfillIneligibleKeys = async (
	database: MaalDatabase,
	scopeKind: ScopeKind,
	scopeId: string
): Promise<Set<string>> =>
	new Set(
		(
			await scopeOutbox(database, scopeKind, scopeId, [
				'acknowledged',
				'pending',
				'sending',
				'quarantined',
				'rejected'
			])
		).map(({ entityKind, aggregateId }) => `${entityKind}\u0000${aggregateId}`)
	);
