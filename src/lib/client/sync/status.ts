import type { MaalDatabase } from '$lib/client/local/database.js';
import type { OutboxRecord } from '$lib/client/local/records.js';
import type { ScopeKind, UtcInstant } from '$lib/domain/contracts/primitives.js';

import { byOccurrence, scopeOutbox, staysOnDevice } from './outbox.js';

/** How far this device got with syncing a household and one member's own data, as stored here. */
export interface SyncStatus {
	/** Changes made here that the server doesn't have yet. */
	readonly waiting: number;
	/** The server has what this device held when the plan started, and refused nothing since. */
	readonly allUploaded: boolean;
	/** When both last synced. `null` until then. */
	readonly lastSyncedAt: UtcInstant | null;
}

/** Whether the server has a newer version of the record than the one it refused. */
const wasReplaced = async (database: MaalDatabase, refused: OutboxRecord): Promise<boolean> => {
	const newer = await database.outbox
		.where('aggregateId')
		.equals(refused.aggregateId)
		.filter(
			(row) =>
				row.status === 'acknowledged' &&
				row.entityKind === refused.entityKind &&
				byOccurrence(row, refused) > 0
		)
		.first();
	return newer !== undefined;
};

const readScope = async (database: MaalDatabase, kind: ScopeKind, id: string) => {
	const [waiting, rejected, scope, uploads] = await Promise.all([
		database.outbox
			.where('[scopeKind+scopeId+status]')
			.anyOf([
				[kind, id, 'pending'],
				[kind, id, 'sending']
			])
			.count(),
		scopeOutbox(database, kind, id, ['rejected']),
		database.syncScopes.get([kind, id]),
		database.backfillCheckpoints
			.where('[scopeKind+scopeId+entityKind]')
			.between([kind, id, ''], [kind, id, '\uffff'])
			.toArray()
	]);
	const replaced = await Promise.all(
		rejected.filter(staysOnDevice).map((row) => wasReplaced(database, row))
	);
	return {
		waiting,
		uploads,
		onlyHere: replaced.includes(false),
		lastSyncedAt: scope?.lastSuccessAt ?? null
	};
};

export const readSyncStatus = async (
	database: MaalDatabase,
	householdId: string,
	workosUserId: string
): Promise<SyncStatus> => {
	const [household, own] = await Promise.all([
		readScope(database, 'household', householdId),
		readScope(database, 'user', workosUserId)
	]);
	const times = [household.lastSyncedAt, own.lastSyncedAt].filter((time) => time !== null);
	return {
		waiting: household.waiting + own.waiting,
		// Everyone uploads recipes of their own, or notes that there are none. Without such a note, as
		// with data saving on, it has not begun.
		allUploaded:
			own.uploads.length > 0 &&
			[...household.uploads, ...own.uploads].every(({ state }) => state === 'complete') &&
			!household.onlyHere &&
			!own.onlyHere,
		lastSyncedAt: times.length === 2 ? times.toSorted()[0]! : null
	};
};
