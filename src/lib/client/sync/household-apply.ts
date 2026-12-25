import { Schema } from 'effect';

import type { MaalDatabase } from '$lib/client/local/database.js';
import { decodedOrNull } from '$lib/client/local/decode-rows.js';
import type { OutboxRecord, SyncScopeRecord } from '$lib/client/local/records.js';
import { LocalDecodeError } from '$lib/domain/contracts/errors.js';
import type { HouseholdPermission } from '$lib/domain/household/contracts.js';
import { householdWritePermission } from '$lib/domain/household/permissions.js';
import { RecipeVersionSchema, type RecipeVersion } from '$lib/domain/recipes/versions.js';
import {
	CatalogSchemas,
	isCatalogEntityKind,
	type CatalogEntityKind,
	type CatalogRow
} from '$lib/domain/taxonomy/schema.js';
import type { MutationReceipt } from '$lib/sync/contracts.js';
import {
	HOUSEHOLD_ROLE_REFUSED,
	HOUSEHOLD_SHARED_VERSION_KIND,
	type HouseholdBootstrapResponse,
	type HouseholdPullResponse,
	type HouseholdSnapshotManifestEntry,
	type HouseholdSyncChange,
	type HouseholdSyncEntityKind
} from '$lib/sync/household-contracts.js';
import {
	decodeHouseholdSyncAggregate,
	HOUSEHOLD_SYNC_ENTITY_DESCRIPTORS,
	type DecodedHouseholdSyncAggregate,
	type HouseholdSyncEntityDescriptor
} from '$lib/sync/household-entities.js';
import { USER_SYNC_ENTITY_DESCRIPTORS } from '$lib/sync/user-entities.js';

import { pruneAcknowledgedOutbox, recordServerChanges, scopeOutbox } from './outbox.js';
import { noteReinstatement } from './reinstatements.js';
import { authoritativeId, mergeReceived, takeStoredId } from './stored-ids.js';

/** The auth slot and household a coordinator applies server changes for. */
export interface HouseholdApplyScope {
	readonly authSlotId: string;
	readonly householdId: string;
}

const keyFor = (entityKind: string, entityId: string): string => `${entityKind}\u0000${entityId}`;

/**
 * Unacknowledged household intent from auth slots that still exist. Rows queued under a slot that is
 * gone (`signed-out:<profileId>`, waiting for that profile to sign in again) are not pushed by anyone
 * here, so they must not mask other profiles' pulls of the same household. Preserve their upload
 * snapshot before replacing the shared record. Needs `authSlots`, `outbox`, and the affected stores
 * in the surrounding transaction.
 */
const pendingHouseholdOutbox = async (
	database: MaalDatabase,
	householdId: string,
	replacements: readonly (Pick<
		DecodedHouseholdSyncAggregate,
		'entityKind' | 'entityId' | 'store'
	> & {
		aggregate?: unknown;
	})[]
): Promise<OutboxRecord[]> => {
	const rows = await scopeOutbox(database, 'household', householdId, [
		'pending',
		'sending',
		'quarantined'
	]);
	const slots = await database.authSlots.bulkGet([
		...new Set(rows.map(({ authSlotId }) => authSlotId))
	]);
	const live = new Set(slots.flatMap((slot) => (slot ? [slot.authSlotId] : [])));
	const deferred = Map.groupBy(
		rows.filter(({ authSlotId }) => !live.has(authSlotId)),
		(row) => keyFor(row.entityKind, row.aggregateId)
	);
	for (const replacement of replacements) {
		const affected = deferred.get(keyFor(replacement.entityKind, replacement.entityId)) ?? [];
		if (affected.length === 0) continue;
		const local = affected.some((row) => row.snapshot === undefined)
			? await database.table(replacement.store).get(replacement.entityId)
			: undefined;
		for (const row of affected) {
			const snapshot = row.snapshot ?? local;
			await database.outbox.update(row.mutationId, {
				snapshot,
				...(replacement.aggregate === undefined
					? {}
					: { authoritativeSnapshot: replacement.aggregate })
			});
			// A page may replace the same aggregate more than once; capture intent only once.
			row.snapshot = snapshot;
		}
	}
	return rows.filter(({ authSlotId }) => live.has(authSlotId));
};

type HouseholdEntityChange = HouseholdSyncChange & { readonly entityKind: HouseholdSyncEntityKind };

/**
 * Splits a page into the household's own changes, each decoded alongside the change it came from,
 * and the rows shared with it: recipe versions, and catalog rows its members have in review. Shared
 * rows are decoded too, so a malformed one fails the page like any other change.
 */
const decodeChanges = (
	householdId: string,
	changes: readonly HouseholdSyncChange[],
	requireSequenceOrder: boolean
) => {
	let prior = -1;
	const own: HouseholdEntityChange[] = [];
	const sharedVersions: RecipeVersion[] = [];
	const sharedCatalogRows: SharedCatalogRow[] = [];
	for (const change of changes) {
		if (requireSequenceOrder && change.sequence <= prior) {
			throw new TypeError('Sync changes must be strictly ordered.');
		}
		prior = change.sequence;
		if (change.entityKind === HOUSEHOLD_SHARED_VERSION_KIND) {
			sharedVersions.push(decodeSharedVersion(change));
			continue;
		}
		if (isCatalogEntityKind(change.entityKind)) {
			const shared = decodeSharedCatalogRow(change.entityKind, change);
			// A row the household keeps to itself is its own record, like a meal.
			if (shared.row.householdId === null) {
				sharedCatalogRows.push(shared);
				continue;
			}
		}
		own.push(change as HouseholdEntityChange);
	}
	return {
		own,
		decoded: own.map((change) => ({
			...decodeHouseholdSyncAggregate(
				change.entityKind,
				change.entityId,
				householdId,
				change.aggregate
			),
			change
		})),
		sharedVersions,
		sharedCatalogRows
	};
};

interface SharedCatalogRow {
	readonly store: (typeof USER_SYNC_ENTITY_DESCRIPTORS)[CatalogEntityKind]['store'];
	readonly row: CatalogRow;
}

const decodeSharedCatalogRow = (
	kind: CatalogEntityKind,
	change: HouseholdSyncChange
): SharedCatalogRow => {
	const { store } = USER_SYNC_ENTITY_DESCRIPTORS[kind];
	try {
		const schema: Schema.Schema.AnyNoContext = CatalogSchemas[kind];
		const row = Schema.decodeUnknownSync(schema)(change.aggregate) as CatalogRow;
		if (row.id !== change.entityId) throw new Error('entity mismatch');
		return { store, row };
	} catch {
		throw new LocalDecodeError({
			operation: `decode shared ${kind}`,
			message: 'A food or unit shared with the household did not match its contract.'
		});
	}
};

/**
 * Stores the catalog rows shared with the household (spec §5.5). When their submitter uses this
 * device too, their own row stays unless the shared one is newer, and so does an unsent edit.
 */
const applySharedCatalogRows = async (
	database: MaalDatabase,
	rows: readonly SharedCatalogRow[]
): Promise<void> => {
	for (const { store, row } of rows) {
		const stored: CatalogRow | undefined = await database.table(store).get(row.id);
		if (stored && stored.revision >= row.revision) continue;
		const unsent = await database.outbox
			.where('aggregateId')
			.equals(row.id)
			.filter(({ scopeKind, status }) => scopeKind === 'user' && status !== 'acknowledged')
			.count();
		if (unsent === 0) await database.table(store).put(row);
	}
};

const decodeSharedVersion = (change: HouseholdSyncChange): RecipeVersion => {
	try {
		const version = Schema.decodeUnknownSync(RecipeVersionSchema)(change.aggregate);
		if (version.id !== change.entityId) throw new Error('entity mismatch');
		return version;
	} catch {
		throw new LocalDecodeError({
			operation: 'decode shared recipe version',
			message: 'A recipe version shared with the household did not match its contract.'
		});
	}
};

/**
 * Stores the recipe versions shared with the household (spec §8.7). A version is immutable, so
 * storing one already here changes nothing.
 */
const applySharedVersions = async (
	database: MaalDatabase,
	versions: readonly RecipeVersion[]
): Promise<void> => {
	if (versions.length === 0) return;
	await database.recipeVersions.bulkPut([...versions]);
};

const mergeHouseholdRecords = async (
	database: MaalDatabase,
	{ authSlotId, householdId }: HouseholdApplyScope,
	received: readonly DecodedHouseholdSyncAggregate[],
	now: Date
): Promise<() => Promise<void>> => {
	const userId = (await database.authSlots.get(authSlotId))?.workosUserId;
	return mergeReceived(
		database,
		{ authSlotId, scopeKind: 'household', scopeId: householdId },
		received.map((record) => {
			const { uniqueKey, conflictGroups }: HouseholdSyncEntityDescriptor =
				HOUSEHOLD_SYNC_ENTITY_DESCRIPTORS[record.entityKind];
			return { ...record, uniqueKey, conflictGroups };
		}),
		// Only its reporter sends a check-in.
		({ reporterUserId }) => reporterUserId === undefined || reporterUserId === userId,
		now
	);
};

const detachMealCheckIns = async (database: MaalDatabase, mealId: string): Promise<void> => {
	const checkIns = await database.mealCheckIns.where('mealId').equals(mealId).toArray();
	for (const checkIn of checkIns) await database.mealCheckIns.update(checkIn.id, { mealId: null });
};

export const applyHouseholdPullPage = async (
	database: MaalDatabase,
	scope: HouseholdApplyScope,
	response: HouseholdPullResponse,
	now = new Date()
): Promise<void> => {
	const { householdId } = scope;
	const { own, decoded, sharedVersions, sharedCatalogRows } = decodeChanges(
		householdId,
		response.changes,
		true
	);
	if (response.changes.some(({ sequence }) => sequence > response.throughSequence)) {
		throw new TypeError('A sync page cannot advance behind one of its changes.');
	}
	const tables = [...decoded, ...sharedCatalogRows].map(({ store }) => database.table(store));
	await database.transaction(
		'rw',
		[
			...new Set(tables),
			database.outbox,
			database.recipeVersions,
			database.mealCheckIns,
			database.authSlots,
			database.syncScopes,
			database.reinstatements
		],
		async () => {
			await applySharedVersions(database, sharedVersions);
			await applySharedCatalogRows(database, sharedCatalogRows);
			const showNewer = await mergeHouseholdRecords(database, scope, decoded, now);
			const pending = await pendingHouseholdOutbox(database, householdId, decoded);
			const pendingKeys = new Set(pending.map((row) => keyFor(row.entityKind, row.aggregateId)));
			const pendingByKey = Map.groupBy(pending, (row) => keyFor(row.entityKind, row.aggregateId));
			const localIntent = new Map<string, unknown>();
			for (const aggregate of decoded) {
				await noteReinstatement(database, aggregate.store, aggregate.change, now);
				const key = keyFor(aggregate.entityKind, aggregate.entityId);
				if (pendingKeys.has(key)) {
					if (!localIntent.has(key)) {
						localIntent.set(key, await database.table(aggregate.store).get(aggregate.entityId));
					}
					for (const row of pendingByKey.get(key) ?? []) {
						await database.outbox.update(row.mutationId, {
							authoritativeSnapshot: aggregate.aggregate
						});
					}
				}
				await database.table(aggregate.store).put(aggregate.aggregate);
				if (
					aggregate.entityKind === 'meal' &&
					aggregate.aggregate.deletedAt !== null &&
					!pendingKeys.has(key)
				) {
					await detachMealCheckIns(database, aggregate.entityId);
				}
			}
			// Pending intent wins until acknowledged, including a hard delete that left no record.
			for (const aggregate of decoded) {
				const key = keyFor(aggregate.entityKind, aggregate.entityId);
				if (!localIntent.has(key)) continue;
				const local = localIntent.get(key);
				const table = database.table(aggregate.store);
				if (local === undefined) await table.delete(aggregate.entityId);
				else await table.put(local);
			}
			await showNewer();
			await recordServerChanges(
				database,
				{ authSlotId: scope.authSlotId, scopeKind: 'household', scopeId: householdId },
				own,
				now
			);
			const current = await database.syncScopes.get(['household', householdId]);
			if (
				current?.cursor !== null &&
				current?.cursor !== undefined &&
				response.throughSequence < current.cursor
			) {
				throw new TypeError('A stale sync page cannot move the local cursor backwards.');
			}
			const next: SyncScopeRecord = {
				scopeKind: 'household',
				scopeId: householdId,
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

export const applyHouseholdMutationReceipts = async (
	database: MaalDatabase,
	householdId: string,
	receipts: readonly MutationReceipt[],
	now = new Date()
): Promise<void> => {
	// What accompanies a refused change goes with it. The person made one change, and reads of one.
	const refused = new Map(
		receipts.flatMap((receipt) =>
			receipt.status === 'rejected' ? [[receipt.mutationId, receipt] as const] : []
		)
	);
	const companions =
		refused.size === 0
			? []
			: (await scopeOutbox(database, 'household', householdId)).flatMap(
					({ mutationId, accompanies }) => {
						const receipt = accompanies === undefined ? undefined : refused.get(accompanies);
						return receipt && !refused.has(mutationId) ? [{ ...receipt, mutationId }] : [];
					}
				);
	const silent = new Set(companions.map(({ mutationId }) => mutationId));
	const resolved = await Promise.all(
		[...receipts, ...companions].map(async (receipt) => {
			const stored = await database.outbox.get(receipt.mutationId);
			const row =
				stored?.scopeKind === 'household' && stored.scopeId === householdId ? stored : undefined;
			const authoritative =
				row && receipt.status === 'rejected' && row.authoritativeSnapshot !== undefined
					? decodeHouseholdSyncAggregate(
							row.entityKind as HouseholdSyncEntityKind,
							authoritativeId(row),
							householdId,
							row.authoritativeSnapshot
						)
					: null;
			return { receipt, row, authoritative };
		})
	);
	const storeOf = (row: OutboxRecord) =>
		HOUSEHOLD_SYNC_ENTITY_DESCRIPTORS[row.entityKind as HouseholdSyncEntityKind].store;
	const tables = resolved.flatMap(({ receipt, row, authoritative }) => [
		...(authoritative ? [database.table(authoritative.store)] : []),
		...(row && receipt.storedEntityId ? [database.table(storeOf(row))] : [])
	]);
	await database.transaction(
		'rw',
		[...new Set(tables), database.mealCheckIns, database.outbox, database.authSlots],
		async () => {
			const restorations = new Map<
				string,
				NonNullable<(typeof resolved)[number]['authoritative']>
			>();
			const acknowledged: OutboxRecord[] = [];
			for (const { receipt, row, authoritative } of resolved) {
				if (!row) continue;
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
				await database.outbox.update(receipt.mutationId, {
					status: 'rejected',
					rejectionCode: receipt.errorCode,
					acknowledgedAt: now.toISOString(),
					...(silent.has(receipt.mutationId) && { rejectionSeenAt: now.toISOString() })
				});
				if (authoritative)
					restorations.set(keyFor(authoritative.entityKind, authoritative.entityId), authoritative);
			}
			await pruneAcknowledgedOutbox(database, acknowledged);
			const unresolvedKeys = new Set(
				(await pendingHouseholdOutbox(database, householdId, [...restorations.values()])).map(
					(row) => keyFor(row.entityKind, row.aggregateId)
				)
			);
			for (const [key, authoritative] of restorations) {
				if (unresolvedKeys.has(key)) continue;
				await database.table(authoritative.store).put(authoritative.aggregate);
				if (authoritative.entityKind === 'meal' && authoritative.aggregate.deletedAt !== null) {
					await detachMealCheckIns(database, authoritative.entityId);
				}
			}
		}
	);
};

/**
 * Takes back what this auth slot changed in the household without `permission`, which the server
 * just refused it (spec §8.6). Its unsent changes become rejections the person is told about, and
 * the membership here loses the permission, so nothing offers the change again. The server's version
 * comes back where it has one, so bootstrap first. A record the server lacks goes only when a
 * refused change created it. One from a backup may exist nowhere else, so it stays.
 */
export const dropRefusedHouseholdChanges = async (
	database: MaalDatabase,
	{ authSlotId, householdId }: HouseholdApplyScope,
	workosUserId: string,
	permission: HouseholdPermission,
	now = new Date()
): Promise<void> => {
	await database.transaction('rw', database.tables, async () => {
		const refused = (await scopeOutbox(database, 'household', householdId)).filter(
			(row) =>
				row.authSlotId === authSlotId && householdWritePermission(row.entityKind) === permission
		);
		await applyHouseholdMutationReceipts(
			database,
			householdId,
			refused.map(({ mutationId }) => ({
				mutationId,
				status: 'rejected' as const,
				sequence: null,
				resultingRevision: null,
				errorCode: HOUSEHOLD_ROLE_REFUSED
			})),
			now
		);
		// Nobody made a backfill row, so nobody is told. A member who may can still upload the record.
		const backfill = refused.filter((row) => row.backfill === true);
		await database.outbox.bulkDelete(backfill.map(({ mutationId }) => mutationId));
		const edits = refused.filter((row) => row.backfill !== true);
		for (const { entityKind, aggregateId, occurredAt, authoritativeSnapshot } of edits) {
			if (entityKind === 'household' || authoritativeSnapshot !== undefined) continue;
			const { store } = HOUSEHOLD_SYNC_ENTITY_DESCRIPTORS[entityKind as HouseholdSyncEntityKind];
			const record: { createdAt?: string } | undefined = await database
				.table(store)
				.get(aggregateId);
			// A command stamps what it creates with its own time. An import keeps the archive's.
			if (record?.createdAt !== occurredAt) continue;
			// The server had it after all, or someone else on this device still has to send it.
			const kept = await database.outbox
				.where('aggregateId')
				.equals(aggregateId)
				.filter((row) => row.entityKind === entityKind && row.status !== 'rejected')
				.count();
			if (kept > 0) continue;
			await database.table(store).delete(aggregateId);
			if (entityKind === 'meal') await detachMealCheckIns(database, aggregateId);
		}
		const membership = await database.memberships
			.where('[householdId+workosUserId]')
			.equals([householdId, workosUserId])
			.first();
		if (!membership) return;
		await database.memberships.update(membership.membershipId, {
			permissions: membership.permissions.filter((held) => held !== permission)
		});
	});
};

export const applyHouseholdBootstrap = async (
	database: MaalDatabase,
	scope: HouseholdApplyScope,
	response: HouseholdBootstrapResponse,
	now = new Date()
): Promise<void> => {
	const { householdId } = scope;
	// Bootstrap pages are sorted by stable entity key for pagination, not by commit sequence.
	const { own, decoded, sharedVersions, sharedCatalogRows } = decodeChanges(
		householdId,
		response.aggregates,
		false
	);
	const tables = [...decoded, ...sharedCatalogRows].map(({ store }) => database.table(store));
	for (const instruction of response.instructions) {
		tables.push(database.table(HOUSEHOLD_SYNC_ENTITY_DESCRIPTORS[instruction.entityKind].store));
	}
	await database.transaction(
		'rw',
		[
			...new Set(tables),
			database.outbox,
			database.recipeVersions,
			database.mealCheckIns,
			database.authSlots,
			database.syncScopes,
			database.reinstatements
		],
		async () => {
			await applySharedVersions(database, sharedVersions);
			await applySharedCatalogRows(database, sharedCatalogRows);
			const showNewer = await mergeHouseholdRecords(database, scope, decoded, now);
			const pending = await pendingHouseholdOutbox(database, householdId, [
				...decoded,
				...response.instructions
					.filter(({ action }) => action === 'delete_acknowledged_absence')
					.map(({ entityKind, entityId }) => ({
						entityKind,
						entityId,
						store: HOUSEHOLD_SYNC_ENTITY_DESCRIPTORS[entityKind].store
					}))
			]);
			const pendingByKey = Map.groupBy(pending, (row) => keyFor(row.entityKind, row.aggregateId));
			const current = await database.syncScopes.get(['household', householdId]);
			for (const aggregate of decoded) {
				// A device that never synced this scope never saw the deletion, so it gets no badge.
				if (current?.cursor != null) {
					await noteReinstatement(database, aggregate.store, aggregate.change, now);
				}
				const key = keyFor(aggregate.entityKind, aggregate.entityId);
				const unsent = pendingByKey.get(key);
				if (unsent) {
					// As with a pull: what comes back if the server refuses the edit.
					for (const { mutationId } of unsent) {
						await database.outbox.update(mutationId, {
							authoritativeSnapshot: aggregate.aggregate
						});
					}
					continue;
				}
				await database.table(aggregate.store).put(aggregate.aggregate);
				if (aggregate.entityKind === 'meal' && aggregate.aggregate.deletedAt !== null) {
					await detachMealCheckIns(database, aggregate.entityId);
				}
			}
			for (const instruction of response.instructions) {
				const key = keyFor(instruction.entityKind, instruction.entityId);
				if (instruction.action !== 'delete_acknowledged_absence' || pendingByKey.has(key)) continue;
				await database
					.table(HOUSEHOLD_SYNC_ENTITY_DESCRIPTORS[instruction.entityKind].store)
					.delete(instruction.entityId);
				if (instruction.entityKind === 'meal') {
					await detachMealCheckIns(database, instruction.entityId);
				}
			}
			await showNewer();
			await recordServerChanges(
				database,
				{ authSlotId: scope.authSlotId, scopeKind: 'household', scopeId: householdId },
				own,
				now
			);
			await database.syncScopes.put({
				scopeKind: 'household',
				scopeId: householdId,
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

const belongsToHousehold = async (
	database: MaalDatabase,
	householdId: string,
	entityKind: HouseholdSyncEntityKind,
	record: Record<string, unknown>
): Promise<boolean> => {
	if (entityKind !== 'meal_check_in') return record.householdId === householdId;
	if (typeof record.mealId === 'string') {
		const meal = await database.meals.get(record.mealId);
		return meal?.householdId === householdId;
	}
	const row = await database.outbox
		.where('aggregateId')
		.equals(String(record.id))
		.filter(
			(candidate) =>
				candidate.scopeKind === 'household' &&
				candidate.scopeId === householdId &&
				candidate.entityKind === entityKind
		)
		.first();
	return row !== undefined;
};

/**
 * What this device holds for the household, for a bootstrap. A damaged record is left out, so the
 * server never answers with an instruction to delete it.
 */
export const buildHouseholdSnapshotManifest = async (
	database: MaalDatabase,
	householdId: string
): Promise<HouseholdSnapshotManifestEntry[]> => {
	const acknowledged = new Set(
		(await scopeOutbox(database, 'household', householdId, ['acknowledged'])).map((row) =>
			keyFor(row.entityKind, row.aggregateId)
		)
	);
	const manifest: HouseholdSnapshotManifestEntry[] = [];
	for (const [entityKind, descriptor] of Object.entries(HOUSEHOLD_SYNC_ENTITY_DESCRIPTORS) as [
		HouseholdSyncEntityKind,
		(typeof HOUSEHOLD_SYNC_ENTITY_DESCRIPTORS)[HouseholdSyncEntityKind]
	][]) {
		const records = (await database.table(descriptor.store).toArray()) as Record<string, unknown>[];
		for (const record of records) {
			if (!(await belongsToHousehold(database, householdId, entityKind, record))) continue;
			const entityId = entityKind === 'household' ? record.householdId : record.id;
			const decoded = decodedOrNull(() =>
				decodeHouseholdSyncAggregate(entityKind, String(entityId), householdId, record)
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
