/**
 * Two devices that make the same thing while apart, such as a check-in on one meal, give it two IDs.
 * The server merges them, once, with the times of both (spec §8.2). Until it has answered, a change
 * made here waits in the outbox under its own ID and with its own time, in its snapshot. The store
 * holds the merged record under the server's ID, with whichever is newer.
 */
import { uuidv7 } from 'uuidv7';

import type { MaalDatabase } from '$lib/client/local/database.js';
import type { OutboxRecord, OutboxStatus } from '$lib/client/local/records.js';
import type { UtcInstant } from '$lib/domain/contracts/primitives.js';
import type { MutationReceipt } from '$lib/sync/contracts.js';

import { byOccurrence, scopeOutbox, syncableRows, type OutboxScope } from './outbox.js';

/** A record the server sent, with the fields only one record can have the same. */
export interface ReceivedRecord {
	readonly entityKind: string;
	readonly entityId: string;
	readonly store: string;
	readonly aggregate: Record<string, unknown> & { readonly updatedAt: string };
	readonly uniqueKey: readonly string[] | undefined;
	readonly conflictGroups: readonly string[];
}

type LocalRecord = Record<string, unknown>;

const UNSENT: readonly OutboxStatus[] = ['pending', 'sending', 'quarantined'];

const isRecord = (value: unknown): value is LocalRecord =>
	typeof value === 'object' && value !== null && !Array.isArray(value);

/** The record's unique key, or null when it has none, like a check-in whose meal is gone. */
const keyOf = (record: LocalRecord, uniqueKey: readonly string[] = []): string[] | null => {
	const values = uniqueKey.map((field) => record[field]);
	return values.length > 0 && values.every((value) => typeof value === 'string') ? values : null;
};

const outboxRowsOf = (
	database: MaalDatabase,
	{ scopeKind, scopeId }: Pick<OutboxRecord, 'scopeKind' | 'scopeId'>,
	entityKind: string,
	entityId: string
): Promise<OutboxRecord[]> =>
	database.outbox
		.where('aggregateId')
		.equals(entityId)
		.filter(
			(row) =>
				row.entityKind === entityKind && row.scopeKind === scopeKind && row.scopeId === scopeId
		)
		.toArray();

/** Lets the unsent changes of a record carry it themselves, because the store is about to lose it. */
const keepInOutbox = async (
	database: MaalDatabase,
	rows: readonly OutboxRecord[],
	record: LocalRecord
): Promise<void> => {
	for (const { mutationId, status, snapshot } of rows) {
		if (UNSENT.includes(status) && snapshot === undefined) {
			await database.outbox.update(mutationId, { snapshot: record });
		}
	}
};

/** An outbox row for a record that this device has yet to send at all. */
const firstRow = (
	scope: OutboxScope,
	{ entityKind, conflictGroups }: ReceivedRecord,
	record: LocalRecord,
	now: Date
): OutboxRecord => {
	const [clock] = Object.values(isRecord(record.conflictClocks) ? record.conflictClocks : {});
	return {
		mutationId: uuidv7(),
		...scope,
		status: 'pending',
		occurredAt: String(record.updatedAt) as UtcInstant,
		aggregateId: String(record.id),
		entityKind,
		conflictGroup: conflictGroups[0]!,
		operation: record.deletedAt === null ? 'upsert' : 'delete',
		originDeviceId:
			isRecord(clock) && typeof clock.originDeviceId === 'string' ? clock.originDeviceId : uuidv7(),
		payload: null,
		snapshot: record,
		nextAttemptAt: now.toISOString() as UtcInstant,
		attempts: 0
	};
};

type ReceivedVersion = Pick<ReceivedRecord, 'entityKind' | 'entityId' | 'aggregate'>;

/** How {@link mergeReceived} says to store a page. */
export interface ReceivedPage {
	/**
	 * Whether the store takes this version of a record: only the last one in the page. An earlier one
	 * can have a unique key that is another record's by now.
	 */
	readonly isStored: (version: ReceivedVersion) => boolean;
	/** Whether the record gave its unique key to another one, so the page decides what shows here. */
	readonly gaveKey: (version: ReceivedVersion) => boolean;
	/** Call it once the page is stored. It shows a change made here again where that is newer. */
	readonly showNewer: () => Promise<void>;
}

const identityOf = ({ entityKind, entityId }: Omit<ReceivedVersion, 'aggregate'>): string =>
	`${entityKind}\u0000${entityId}`;

/**
 * Makes room for the records of a page whose unique key another record on this device has. Call it in
 * the transaction that stores them, before reading the outbox. `maySend` says whether this person's
 * slot sends a record.
 */
export const mergeReceived = async (
	database: MaalDatabase,
	scope: OutboxScope,
	received: readonly ReceivedRecord[],
	maySend: (record: LocalRecord) => boolean,
	now: Date
): Promise<ReceivedPage> => {
	const last = new Map(received.map((record) => [identityOf(record), record.aggregate]));
	const gone = new Set<string>();
	const latest = received.flatMap((record) => {
		const key = keyOf(record.aggregate, record.uniqueKey);
		return key === null || last.get(identityOf(record)) !== record.aggregate
			? []
			: [{ ...record, key, uniqueKey: record.uniqueKey! }];
	});
	for (const record of latest) {
		const { entityKind, entityId, store, uniqueKey, key } = record;
		const table = database.table<LocalRecord, string>(store);
		const here = await table
			.where(`[${uniqueKey.join('+')}]`)
			.equals(key)
			.first();
		if (!here || here.id === entityId) continue;
		const rows = await outboxRowsOf(database, scope, entityKind, String(here.id));
		await keepInOutbox(database, rows, here);
		const identity = identityOf({ entityKind, entityId: String(here.id) });
		gone.add(identity);
		// One that never went up still counts. One the server answered about is the server's to say.
		if (rows.length === 0 && !last.has(identity) && maySend(here)) {
			await database.outbox.add(firstRow(scope, record, here, now));
		}
		await table.delete(String(here.id));
	}

	const showNewer = async () => {
		if (latest.length === 0) return;
		const unsent = await syncableRows(
			database,
			await scopeOutbox(database, scope.scopeKind, scope.scopeId, UNSENT)
		);
		for (const { entityKind, entityId, store, aggregate, uniqueKey, key } of latest) {
			const waiting = unsent.filter(
				(row) =>
					row.entityKind === entityKind &&
					row.aggregateId !== entityId &&
					isRecord(row.snapshot) &&
					keyOf(row.snapshot, uniqueKey)?.every((value, index) => value === key[index])
			);
			for (const { mutationId } of waiting) {
				await database.outbox.update(mutationId, { authoritativeSnapshot: aggregate });
			}
			const newest = waiting.toSorted(byOccurrence).at(-1);
			if (
				newest === undefined ||
				Date.parse(newest.occurredAt) <= Date.parse(aggregate.updatedAt) ||
				// A change made to the merged record since is newer than either.
				unsent.some((row) => row.entityKind === entityKind && row.aggregateId === entityId)
			) {
				continue;
			}
			await database.table(store).put({ ...(newest.snapshot as LocalRecord), id: entityId });
		}
	};
	return {
		isStored: (record) => last.get(identityOf(record)) === record.aggregate,
		gaveKey: (record) => gone.has(identityOf(record)),
		showNewer
	};
};

/**
 * Moves an accepted record to the ID the server holds it under. Changes to it that are still unsent
 * keep their own ID, so the server compares those too. Call it in the transaction that applies the
 * receipt.
 */
export const takeStoredId = async (
	database: MaalDatabase,
	store: string,
	row: OutboxRecord,
	storedId: string
): Promise<void> => {
	const table = database.table<LocalRecord, string>(store);
	const here = await table.get(row.aggregateId);
	// A pull that came first already moved it.
	if (here === undefined) return;
	await keepInOutbox(
		database,
		await outboxRowsOf(database, row, row.entityKind, row.aggregateId),
		here
	);
	await table.delete(row.aggregateId);
	if ((await table.get(storedId)) === undefined) await table.put({ ...here, id: storedId });
};

/**
 * Whether the server's record comes back after this answer: when it refused the change, or when a pull
 * has already brought the change and what came after it, because an earlier answer got lost.
 */
export const comesBack = (
	{ authoritativeSnapshot }: OutboxRecord,
	{ status, resultingRevision }: MutationReceipt
): boolean =>
	isRecord(authoritativeSnapshot) &&
	(status === 'rejected' ||
		(resultingRevision !== null && Number(authoritativeSnapshot.revision) >= resultingRevision));

/** The ID of the server's record of this change. */
export const authoritativeId = ({ authoritativeSnapshot, aggregateId }: OutboxRecord): string =>
	isRecord(authoritativeSnapshot) && typeof authoritativeSnapshot.id === 'string'
		? authoritativeSnapshot.id
		: aggregateId;
