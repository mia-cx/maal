import { uuidv7 } from 'uuidv7';

import type { MaalDatabase } from '$lib/client/local/database.js';
import type { UtcInstant } from '$lib/domain/contracts/primitives.js';

import type { OutboxScope } from './outbox.js';

/** A record the server sent, with the fields only one record can have the same. */
export interface ReceivedRecord {
	readonly entityKind: string;
	readonly entityId: string;
	readonly store: string;
	readonly aggregate: Record<string, unknown> & { readonly updatedAt: string };
	readonly uniqueKey: readonly string[] | undefined;
}

/**
 * Two devices that make the same thing while apart, such as a check-in on one meal, give it two IDs.
 * Before the server's record is stored, this moves what is here to the server's ID (spec §8.2). The
 * newer one wins. When that is the one here, it stays under the server's ID and is sent. Otherwise
 * the server's replaces it, and an edit that was still unsent becomes a rejection the person sees.
 *
 * `maySend` says whether this person's slot sends a record. Call it in the transaction that stores
 * the records, before reading the outbox.
 */
export const adoptStoredIds = async (
	database: MaalDatabase,
	scope: OutboxScope,
	received: readonly ReceivedRecord[],
	maySend: (aggregate: Record<string, unknown>) => boolean,
	now: Date
): Promise<void> => {
	const at = now.toISOString() as UtcInstant;
	// A page can hold several changes of one record; the last one is what it is now.
	const latest = new Map(received.map((record) => [record.entityId, record]));
	for (const { entityKind, entityId, store, aggregate, uniqueKey } of latest.values()) {
		const values = (uniqueKey ?? []).map((field) => aggregate[field]);
		if (values.length === 0 || values.some((value) => typeof value !== 'string')) continue;
		const table = database.table<Record<string, unknown>, string>(store);
		const here = await table
			.where(`[${uniqueKey!.join('+')}]`)
			.equals(values as string[])
			.first();
		if (!here || here.id === entityId) continue;

		const rows = await database.outbox
			.where('aggregateId')
			.equals(String(here.id))
			.filter(
				(row) =>
					row.entityKind === entityKind &&
					row.scopeKind === scope.scopeKind &&
					row.scopeId === scope.scopeId
			)
			.toArray();
		const edits = rows.filter(
			({ status, backfill }) => (status === 'pending' || status === 'sending') && backfill !== true
		);
		const wasSynced = rows.some(({ status }) => status === 'acknowledged');
		// Without an edit to send, one that never synced still counts from when it was last changed.
		const changedAt =
			edits.length > 0
				? Math.max(...edits.map(({ occurredAt }) => Date.parse(occurredAt)))
				: wasSynced || !maySend(here)
					? Number.NEGATIVE_INFINITY
					: Date.parse(String(here.updatedAt));
		const staysHere = changedAt > Date.parse(aggregate.updatedAt);

		await table.delete(String(here.id));
		if (staysHere) await table.put({ ...here, id: entityId });
		for (const row of rows) {
			if (row.backfill === true || row.status === 'acknowledged') {
				await database.outbox.delete(row.mutationId);
				continue;
			}
			await database.outbox.update(row.mutationId, {
				aggregateId: entityId,
				...(typeof row.snapshot === 'object' && row.snapshot !== null
					? { snapshot: { ...row.snapshot, id: entityId } }
					: {}),
				...(edits.includes(row) && !staysHere
					? { status: 'rejected', rejectionCode: 'historical_loser', acknowledgedAt: at }
					: {})
			});
		}
		if (!staysHere || edits.length > 0) continue;
		const [[conflictGroup, clock] = []] = Object.entries(
			(here.conflictClocks ?? {}) as Record<string, { originDeviceId: string }>
		);
		if (conflictGroup === undefined || clock === undefined) continue;
		await database.outbox.add({
			mutationId: uuidv7(),
			...scope,
			status: 'pending',
			occurredAt: String(here.updatedAt) as UtcInstant,
			aggregateId: entityId,
			entityKind,
			conflictGroup,
			operation: here.deletedAt === null ? 'upsert' : 'delete',
			originDeviceId: clock.originDeviceId,
			payload: {},
			nextAttemptAt: at,
			attempts: 0
		});
	}
};
