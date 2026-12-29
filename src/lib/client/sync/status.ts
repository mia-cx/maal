import type { MaalDatabase } from '$lib/client/local/database.js';
import type { ScopeKind, UtcInstant } from '$lib/domain/contracts/primitives.js';

/** How far this device got with syncing a household and one member's own data, as stored here. */
export interface SyncStatus {
	/** Changes made here that the server doesn't have yet. */
	readonly waiting: number;
	/** What this device already held when the plan started is on the server too. */
	readonly firstUploadDone: boolean;
	/** When both last synced. `null` until then. */
	readonly lastSyncedAt: UtcInstant | null;
}

const readScope = async (database: MaalDatabase, kind: ScopeKind, id: string) => {
	const [waiting, scope, uploads] = await Promise.all([
		database.outbox
			.where('[scopeKind+scopeId+status]')
			.anyOf([
				[kind, id, 'pending'],
				[kind, id, 'sending']
			])
			.count(),
		database.syncScopes.get([kind, id]),
		database.backfillCheckpoints
			.where('[scopeKind+scopeId+entityKind]')
			.between([kind, id, ''], [kind, id, '\uffff'])
			.toArray()
	]);
	return { waiting, uploads, lastSyncedAt: scope?.lastSuccessAt ?? null };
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
		firstUploadDone:
			own.uploads.length > 0 &&
			[...household.uploads, ...own.uploads].every(({ state }) => state === 'complete'),
		lastSyncedAt: times.length === 2 ? times.toSorted()[0]! : null
	};
};
