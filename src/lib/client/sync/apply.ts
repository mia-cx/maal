import type { MaalDatabase } from '$lib/client/local/database.js';
import { decodedOrNull } from '$lib/client/local/decode-rows.js';
import type { OutboxRecord, SyncScopeRecord } from '$lib/client/local/records.js';
import {
	decodeUserSyncAggregate,
	syncsForUser,
	USER_SYNC_ENTITY_DESCRIPTORS,
	type DecodedUserSyncAggregate,
	type UserSyncEntityDescriptor
} from '$lib/sync/user-entities.js';
import {
	MAX_MANIFEST_ENTRIES,
	type BootstrapResponse,
	type MutationReceipt,
	type PullResponse,
	type SnapshotManifestEntry,
	type SyncChange,
	type UserSyncEntityKind
} from '$lib/sync/contracts.js';

import { pruneAcknowledgedOutbox, recordServerChanges, scopeOutbox } from './outbox.js';
import { goneVersion, refusedMealTables, removeGoneVersions } from './refused-meals.js';
import { noteReinstatement } from './reinstatements.js';
import {
	authoritativeId,
	comesBack,
	mergeReceived,
	takeStoredId,
	type ReceivedPage
} from './stored-ids.js';

/** The auth slot and user a coordinator applies server changes for. */
export interface UserApplyScope {
	readonly authSlotId: string;
	readonly workosUserId: string;
}

const keyFor = (entityKind: string, entityId: string): string => `${entityKind}\u0000${entityId}`;

/** Stores a synced aggregate, or removes it when `aggregate` is undefined. */
const storeAggregate = async (
	database: MaalDatabase,
	store: string,
	entityId: string,
	aggregate: unknown
): Promise<void> => {
	if (aggregate === undefined) await database.table(store).delete(entityId);
	else await database.table(store).put(aggregate);
};

const pendingUserOutbox = (database: MaalDatabase, workosUserId: string): Promise<OutboxRecord[]> =>
	scopeOutbox(database, 'user', workosUserId);

const mergeUserRecords = (
	database: MaalDatabase,
	{ authSlotId, workosUserId }: UserApplyScope,
	received: readonly DecodedUserSyncAggregate[],
	now: Date
): Promise<ReceivedPage> =>
	mergeReceived(
		database,
		{ authSlotId, scopeKind: 'user', scopeId: workosUserId },
		received.map((record) => {
			const { uniqueKey, conflictGroups }: UserSyncEntityDescriptor =
				USER_SYNC_ENTITY_DESCRIPTORS[record.entityKind];
			return { ...record, uniqueKey, conflictGroups };
		}),
		() => true,
		now
	);

const decodedChanges = (
	workosUserId: string,
	changes: readonly SyncChange[],
	requireSequenceOrder: boolean
): ReturnType<typeof decodeUserSyncAggregate>[] => {
	let prior = -1;
	return changes.map((change) => {
		if (requireSequenceOrder && change.sequence <= prior) {
			throw new TypeError('Sync changes must be strictly ordered.');
		}
		prior = change.sequence;
		return decodeUserSyncAggregate(
			change.entityKind,
			change.entityId,
			workosUserId,
			change.aggregate
		);
	});
};

export const applyUserPullPage = async (
	database: MaalDatabase,
	scope: UserApplyScope,
	response: PullResponse,
	now = new Date()
): Promise<void> => {
	const { workosUserId } = scope;
	const decoded = decodedChanges(workosUserId, response.changes, true);
	if (response.changes.some(({ sequence }) => sequence > response.throughSequence)) {
		throw new TypeError('A sync page cannot advance behind one of its changes.');
	}
	const tables = decoded.map(({ store }) => database.table(store));
	await database.transaction(
		'rw',
		[
			...new Set(tables),
			database.outbox,
			database.authSlots,
			database.syncScopes,
			database.reinstatements
		],
		async () => {
			const page = await mergeUserRecords(database, scope, decoded, now);
			const pending = await pendingUserOutbox(database, workosUserId);
			const pendingKeys = new Set(pending.map((row) => keyFor(row.entityKind, row.aggregateId)));
			const pendingByKey = Map.groupBy(pending, (row) => keyFor(row.entityKind, row.aggregateId));
			const localIntent = new Map<string, unknown>();
			for (const [index, aggregate] of decoded.entries()) {
				await noteReinstatement(database, aggregate.store, response.changes[index]!, now);
				const key = keyFor(aggregate.entityKind, aggregate.entityId);
				if (pendingKeys.has(key) && !page.gaveKey(aggregate)) {
					if (!localIntent.has(key)) {
						localIntent.set(key, await database.table(aggregate.store).get(aggregate.entityId));
					}
					for (const row of pendingByKey.get(key) ?? []) {
						await database.outbox.update(row.mutationId, {
							authoritativeSnapshot: aggregate.aggregate
						});
					}
				}
				if (!page.isStored(aggregate)) continue;
				await storeAggregate(database, aggregate.store, aggregate.entityId, aggregate.aggregate);
			}
			// Pending intent wins until acknowledged, including a hard delete that left no record.
			for (const aggregate of decoded) {
				const key = keyFor(aggregate.entityKind, aggregate.entityId);
				if (!localIntent.has(key)) continue;
				await storeAggregate(database, aggregate.store, aggregate.entityId, localIntent.get(key));
			}
			await page.showNewer();
			await recordServerChanges(
				database,
				{ authSlotId: scope.authSlotId, scopeKind: 'user', scopeId: workosUserId },
				response.changes,
				now
			);
			const current = await database.syncScopes.get(['user', workosUserId]);
			if (
				current?.cursor !== null &&
				current?.cursor !== undefined &&
				response.throughSequence < current.cursor
			) {
				throw new TypeError('A stale sync page cannot move the local cursor backwards.');
			}
			const next: SyncScopeRecord = {
				scopeKind: 'user',
				scopeId: workosUserId,
				cursor: response.throughSequence,
				bootstrapGeneration: response.bootstrapGeneration,
				retainedFloor: response.retainedFloor,
				state: 'syncing',
				leaseOwner: current?.leaseOwner ?? null,
				leaseExpiresAt: current?.leaseExpiresAt ?? null,
				lastSuccessAt: now.toISOString() as `${string}Z`,
				lastErrorCode: null
			};
			await database.syncScopes.put(next);
		}
	);
};

export const applyUserMutationReceipts = async (
	database: MaalDatabase,
	workosUserId: string,
	receipts: readonly MutationReceipt[],
	now = new Date()
): Promise<void> => {
	const resolved = await Promise.all(
		receipts.map(async (receipt) => {
			const stored = await database.outbox.get(receipt.mutationId);
			const row =
				stored?.scopeKind === 'user' && stored.scopeId === workosUserId ? stored : undefined;
			const authoritative =
				row && comesBack(row, receipt)
					? decodeUserSyncAggregate(
							row.entityKind as UserSyncEntityKind,
							authoritativeId(row),
							workosUserId,
							row.authoritativeSnapshot
						)
					: null;
			return { receipt, row, authoritative };
		})
	);
	const storeOf = (row: OutboxRecord) =>
		USER_SYNC_ENTITY_DESCRIPTORS[row.entityKind as UserSyncEntityKind].store;
	const tables = new Set([
		...resolved.flatMap(({ receipt, row, authoritative }) => [
			...(authoritative ? [database.table(authoritative.store)] : []),
			...(row && receipt.storedEntityId ? [database.table(storeOf(row))] : [])
		]),
		...refusedMealTables(database)
	]);
	await database.transaction('rw', [...tables], async () => {
		const restorations = new Map<string, NonNullable<(typeof resolved)[number]['authoritative']>>();
		const acknowledged: OutboxRecord[] = [];
		for (const { receipt, row, authoritative } of resolved) {
			if (!row) continue;
			if (authoritative) {
				restorations.set(keyFor(authoritative.entityKind, authoritative.entityId), authoritative);
			}
			if (receipt.status === 'accepted' || receipt.status === 'duplicate') {
				const aggregateId = receipt.storedEntityId ?? row.aggregateId;
				await database.outbox.update(receipt.mutationId, {
					aggregateId,
					status: 'acknowledged',
					acknowledgedSequence: receipt.sequence,
					acknowledgedAt: now.toISOString()
				});
				if (aggregateId !== row.aggregateId) {
					await takeStoredId(database, storeOf(row), row, aggregateId);
				}
				acknowledged.push({ ...row, aggregateId });
				continue;
			}
			if (!('errorCode' in receipt)) continue;
			// The version of an edit that was refused too.
			const isGoneVersion =
				row.entityKind === 'recipeVersion' && receipt.errorCode === 'tombstoned_entity';
			await database.outbox.update(
				receipt.mutationId,
				isGoneVersion
					? goneVersion(now)
					: {
							status: 'rejected',
							rejectionCode: receipt.errorCode,
							acknowledgedAt: now.toISOString()
						}
			);
		}
		await pruneAcknowledgedOutbox(database, acknowledged);
		await removeGoneVersions(database, [workosUserId]);
		const unresolvedKeys = new Set(
			(await pendingUserOutbox(database, workosUserId)).map((row) =>
				keyFor(row.entityKind, row.aggregateId)
			)
		);
		for (const [key, { store, entityId, aggregate }] of restorations) {
			if (!unresolvedKeys.has(key)) await storeAggregate(database, store, entityId, aggregate);
		}
	});
};

export const applyUserBootstrap = async (
	database: MaalDatabase,
	scope: UserApplyScope,
	response: BootstrapResponse,
	now = new Date()
): Promise<void> => {
	const { workosUserId } = scope;
	// Bootstrap pages use a stable entity-key order for pagination, not commit order.
	const decoded = decodedChanges(workosUserId, response.aggregates, false);
	const tables = [...new Set(decoded.map(({ store }) => database.table(store)))];
	for (const instruction of response.instructions) {
		tables.push(database.table(USER_SYNC_ENTITY_DESCRIPTORS[instruction.entityKind].store));
	}
	await database.transaction(
		'rw',
		[
			...new Set([...tables, ...refusedMealTables(database)]),
			database.authSlots,
			database.syncScopes,
			database.reinstatements
		],
		async () => {
			const page = await mergeUserRecords(database, scope, decoded, now);
			const pending = await pendingUserOutbox(database, workosUserId);
			const pendingByKey = Map.groupBy(pending, (row) => keyFor(row.entityKind, row.aggregateId));
			const current = await database.syncScopes.get(['user', workosUserId]);
			for (const [index, aggregate] of decoded.entries()) {
				// A device that never synced this scope never saw the deletion, so it gets no badge.
				if (current?.cursor != null) {
					await noteReinstatement(database, aggregate.store, response.aggregates[index]!, now);
				}
				const unsent = pendingByKey.get(keyFor(aggregate.entityKind, aggregate.entityId));
				if (unsent && !page.gaveKey(aggregate)) {
					// As with a pull: what comes back if the server refuses the edit.
					for (const { mutationId } of unsent) {
						await database.outbox.update(mutationId, {
							authoritativeSnapshot: aggregate.aggregate
						});
					}
					continue;
				}
				await storeAggregate(database, aggregate.store, aggregate.entityId, aggregate.aggregate);
			}
			for (const instruction of response.instructions) {
				const { action, entityKind, entityId } = instruction;
				if (
					action !== 'delete_acknowledged_absence' ||
					pendingByKey.has(keyFor(entityKind, entityId))
				) {
					continue;
				}
				if (entityKind === 'recipeVersion') {
					await database.outbox
						.where('aggregateId')
						.equals(entityId)
						.filter((row) => row.entityKind === entityKind)
						.modify(goneVersion(now));
					continue;
				}
				const { store } = USER_SYNC_ENTITY_DESCRIPTORS[entityKind];
				await storeAggregate(database, store, entityId, undefined);
			}
			await removeGoneVersions(database, [workosUserId]);
			await page.showNewer();
			await recordServerChanges(
				database,
				{ authSlotId: scope.authSlotId, scopeKind: 'user', scopeId: workosUserId },
				response.aggregates,
				now
			);
			await database.syncScopes.put({
				scopeKind: 'user',
				scopeId: workosUserId,
				cursor: response.hasMore ? (current?.cursor ?? null) : response.throughSequence,
				bootstrapGeneration: response.bootstrapGeneration,
				retainedFloor: response.retainedFloor,
				state: response.hasMore ? 'bootstrapRequired' : 'syncing',
				leaseOwner: current?.leaseOwner ?? null,
				leaseExpiresAt: current?.leaseExpiresAt ?? null,
				lastSuccessAt: now.toISOString() as `${string}Z`,
				lastErrorCode: null
			});
		}
	);
};

/**
 * Splits a manifest into lists the server takes: the one that goes with the first page, and the
 * others. The server only says which records of a list are gone, so each list can go alone. Send the
 * others first, because the last page moves the cursor and a reload that stops before it starts over.
 */
export const manifestParts = <Entry>(
	manifest: readonly Entry[]
): { readonly first: readonly Entry[]; readonly others: readonly (readonly Entry[])[] } => {
	const others: (readonly Entry[])[] = [];
	for (let at = MAX_MANIFEST_ENTRIES; at < manifest.length; at += MAX_MANIFEST_ENTRIES) {
		others.push(manifest.slice(at, at + MAX_MANIFEST_ENTRIES));
	}
	return { first: manifest.slice(0, MAX_MANIFEST_ENTRIES), others };
};

/**
 * What this device holds for the user, for a bootstrap. A damaged record is left out, so the server
 * never answers with an instruction to delete it.
 */
export const buildUserSnapshotManifest = async (
	database: MaalDatabase,
	workosUserId: string
): Promise<SnapshotManifestEntry[]> => {
	const acknowledged = new Set(
		(await scopeOutbox(database, 'user', workosUserId, ['acknowledged'])).map((row) =>
			keyFor(row.entityKind, row.aggregateId)
		)
	);
	const manifest: SnapshotManifestEntry[] = [];
	for (const [entityKind, descriptor] of Object.entries(USER_SYNC_ENTITY_DESCRIPTORS) as [
		UserSyncEntityKind,
		(typeof USER_SYNC_ENTITY_DESCRIPTORS)[UserSyncEntityKind]
	][]) {
		const records = (await database.table(descriptor.store).toArray()) as Record<string, unknown>[];
		for (const record of records) {
			if (!syncsForUser(record, workosUserId)) continue;
			const decoded = decodedOrNull(() =>
				decodeUserSyncAggregate(entityKind, String(record.id), workosUserId, record)
			);
			if (decoded === null) continue;
			manifest.push({
				entityKind,
				entityId: decoded.entityId,
				revision: decoded.aggregate.revision,
				updatedAt: decoded.aggregate.updatedAt as `${string}Z`,
				previousServerAck: acknowledged.has(keyFor(entityKind, decoded.entityId))
			});
		}
	}
	return manifest;
};
