import { JSON_IDS } from '$lib/server/sync/d1-snapshot.js';
import { recipeUnusedSql } from '$lib/server/sync/recipe-versions.js';

export type SyncAudienceKind = 'user' | 'household';

interface ChangeRetentionRow {
	seq: number;
	audience_id: string;
}

export interface SyncRetentionBatchResult {
	readonly audienceKind: SyncAudienceKind;
	readonly serverNow: string;
	readonly changesDeleted: number;
	readonly receiptsDeleted: number;
	readonly tombstonesDeleted: number;
	readonly scopesAdvanced: number;
}

export interface SyncRetentionResult {
	readonly serverNow: string;
	/** Changes and recipe versions that still held what someone deleted for good. */
	readonly deletedContentRemoved: number;
	readonly changesDeleted: number;
	readonly receiptsDeleted: number;
	readonly tombstonesDeleted: number;
	readonly scopesAdvanced: number;
	/** False when the time was up first. The next run goes on from there. */
	readonly complete: boolean;
}

/** A change can hold a whole recipe, and D1 stops a query after 30 seconds. */
const BATCH_SIZE = 1_000;

/** A cron run gets 15 minutes and 10,000 queries, and the rest of the maintenance needs its share. */
const TIME_LIMIT_MS = 5 * 60_000;
const MAX_BATCHES = 1_500;

const DAY_MS = 86_400_000;

const validateBatchSize = (batchSize: number): number => {
	if (!Number.isSafeInteger(batchSize) || batchSize < 1 || batchSize > BATCH_SIZE) {
		throw new TypeError(`Sync retention batch size must be between 1 and ${BATCH_SIZE}.`);
	}
	return batchSize;
};

export const readD1ServerNow = async (database: D1Database): Promise<string> => {
	const row = await database
		.prepare("SELECT strftime('%Y-%m-%dT%H:%M:%fZ', 'now') AS now")
		.first<{ now: string }>();
	if (!row?.now) throw new TypeError('D1 did not return its server time.');
	return row.now;
};

/**
 * Deletes the changes and moves each audience's floor past the highest one removed. A kept deletion
 * can be older than a removed edit, so the lowest remaining sequence is not a safe floor. The floor
 * never moves back.
 */
const deleteChangesAndAdvanceFloors = async (
	database: D1Database,
	input: {
		readonly audienceKind: SyncAudienceKind;
		readonly now: string;
		readonly changes: readonly ChangeRetentionRow[];
	}
): Promise<{ changesDeleted: number; scopesAdvanced: number }> => {
	if (input.changes.length === 0) return { changesDeleted: 0, scopesAdvanced: 0 };
	const highestRemovedByAudience = new Map<string, number>();
	for (const { audience_id: id, seq } of input.changes) {
		highestRemovedByAudience.set(id, Math.max(seq, highestRemovedByAudience.get(id) ?? 0));
	}
	const [deleted] = await database.batch([
		database
			.prepare(`DELETE FROM sync_changes WHERE rowid IN (${JSON_IDS})`)
			.bind(JSON.stringify(input.changes.map(({ seq }) => seq))),
		database
			.prepare(
				`UPDATE sync_scope_state SET
				 bootstrap_generation = bootstrap_generation + 1,
				 earliest_retained_sequence = COALESCE(
				  (SELECT MIN(seq) FROM sync_changes
				   WHERE audience_kind = ?1 AND audience_id = sync_scope_state.audience_id
				   AND seq > removed.highest),
				  latest_sequence),
				 updated_at = ?2
				 FROM (SELECT json_extract(value, '$[0]') AS id, json_extract(value, '$[1]') AS highest
				  FROM json_each(?3)) removed
				 WHERE audience_kind = ?1 AND audience_id = removed.id
				 AND earliest_retained_sequence <= removed.highest`
			)
			.bind(input.audienceKind, input.now, JSON.stringify([...highestRemovedByAudience]))
	]);
	return {
		changesDeleted: deleted?.meta.changes ?? 0,
		scopesAdvanced: highestRemovedByAudience.size
	};
};

export const pruneSyncRetentionBatch = async (
	database: D1Database,
	input: {
		readonly audienceKind: SyncAudienceKind;
		readonly now: string;
		readonly changeCutoff: string;
		readonly batchSize?: number;
	}
): Promise<SyncRetentionBatchResult> => {
	const batchSize = validateBatchSize(input.batchSize ?? 100);
	const { results: changes } = await database
		.prepare(
			`SELECT seq, audience_id FROM sync_changes
			 WHERE audience_kind = ?1 AND tombstone_expires_at IS NULL AND received_at < ?2
			 UNION ALL
			 SELECT seq, audience_id FROM sync_changes
			 WHERE audience_kind = ?1 AND tombstone_expires_at <= ?3
			 LIMIT ?4`
		)
		.bind(input.audienceKind, input.changeCutoff, input.now, batchSize)
		.all<ChangeRetentionRow>();
	const removed = await deleteChangesAndAdvanceFloors(database, {
		audienceKind: input.audienceKind,
		now: input.now,
		changes
	});
	const deleteExpired = (table: string, expiry: string) =>
		database
			.prepare(
				`DELETE FROM ${table} WHERE rowid IN (
				  SELECT rowid FROM ${table} WHERE audience_kind = ? AND ${expiry} <= ?
				  ORDER BY ${expiry} LIMIT ?)`
			)
			.bind(input.audienceKind, input.now, batchSize);
	const [receipts, tombstones] = await database.batch([
		deleteExpired('sync_mutation_receipts', 'retain_until'),
		deleteExpired('sync_tombstones', 'expires_at')
	]);
	return {
		audienceKind: input.audienceKind,
		serverNow: input.now,
		...removed,
		receiptsDeleted: receipts?.meta.changes ?? 0,
		tombstonesDeleted: tombstones?.meta.changes ?? 0
	};
};

/**
 * Deletes the versions of recipes that were deleted for good, once no meal and no check-in shows them.
 * D1 knew such a recipe, and has no row for it any more. A version can arrive shortly before an edit
 * that brings its recipe back (spec §8.5), so one from the past day waits.
 */
const removeForgottenVersions = async (
	database: D1Database,
	now: string,
	batchSize: number
): Promise<number> => {
	const dayAgo = new Date(Date.parse(now) - DAY_MS).toISOString();
	const forgotten = (columns: string) =>
		`SELECT ${columns} FROM recipe_versions v
		 WHERE NOT EXISTS (SELECT 1 FROM recipes WHERE id = v.recipe_id)
		 AND EXISTS (SELECT 1 FROM sync_entity_versions WHERE audience_kind = 'user'
		  AND audience_id = v.owner_user_id AND entity_kind = 'recipe' AND entity_id = v.recipe_id)
		 AND ${recipeUnusedSql('v.recipe_id')}
		 AND NOT EXISTS (SELECT 1 FROM sync_changes WHERE entity_kind = 'recipeVersion'
		  AND entity_id = v.id AND received_at > ?1)
		 ORDER BY v.recipe_id, v.effective_at, v.rowid LIMIT ?2`;
	const [, versions] = await database.batch([
		database
			.prepare(
				`DELETE FROM sync_entity_versions WHERE audience_kind = 'user'
				 AND entity_kind = 'recipeVersion'
				 AND (audience_id, entity_id) IN (${forgotten('v.owner_user_id, v.id')})`
			)
			.bind(dayAgo, batchSize),
		database
			.prepare(`DELETE FROM recipe_versions WHERE rowid IN (${forgotten('v.rowid')})`)
			.bind(dayAgo, batchSize)
	]);
	return versions?.meta.changes ?? 0;
};

const deleteChanges = async (
	database: D1Database,
	selectSequences: string,
	batchSize: number
): Promise<number> =>
	(
		await database
			.prepare(`DELETE FROM sync_changes WHERE seq IN (${selectSequences} LIMIT ?)`)
			.bind(batchSize)
			.run()
	).meta.changes;

/**
 * Changes that carried a recipe version which is gone, in its owner's log and in those of households.
 * A version only goes once nothing shows it, so a device that missed one needs nothing, and no floor
 * moves.
 */
const CHANGES_OF_GONE_VERSIONS = `SELECT c.seq FROM sync_changes c
	WHERE c.entity_kind = 'recipeVersion'
	AND NOT EXISTS (SELECT 1 FROM recipe_versions WHERE id = c.entity_id)`;

/**
 * Changes from before their record's deletion. A device that missed them only needs that deletion,
 * which comes later in the log, so no floor moves.
 */
const CHANGES_BEFORE_DELETION = `SELECT c.seq FROM sync_tombstones t
	CROSS JOIN sync_changes c ON c.entity_kind = t.entity_kind AND c.entity_id = t.entity_id
	WHERE c.seq < t.deletion_sequence
	AND c.audience_kind = t.audience_kind AND c.audience_id = t.audience_id`;

/**
 * Removes what sync no longer needs, batch by batch, until nothing is left or its share of the cron
 * run is over: first what still holds records that were deleted for good, then edits after 90 days,
 * and deletions and receipts after a year. Every batch is complete in itself, so a run can stop
 * behind any of them.
 */
export const runScheduledSyncRetention = async (
	database: D1Database,
	batchSize = BATCH_SIZE
): Promise<SyncRetentionResult> => {
	validateBatchSize(batchSize);
	const serverNow = await readD1ServerNow(database);
	const changeCutoff = new Date(Date.parse(serverNow) - 90 * DAY_MS).toISOString();
	const total = {
		deletedContentRemoved: 0,
		changesDeleted: 0,
		receiptsDeleted: 0,
		tombstonesDeleted: 0,
		scopesAdvanced: 0
	};
	const removeContent = async (removed: Promise<number>): Promise<boolean> => {
		total.deletedContentRemoved += await removed;
		return (await removed) >= batchSize;
	};
	const prune = async (audienceKind: SyncAudienceKind): Promise<boolean> => {
		const batch = await pruneSyncRetentionBatch(database, {
			audienceKind,
			now: serverNow,
			changeCutoff,
			batchSize
		});
		total.changesDeleted += batch.changesDeleted;
		total.receiptsDeleted += batch.receiptsDeleted;
		total.tombstonesDeleted += batch.tombstonesDeleted;
		total.scopesAdvanced += batch.scopesAdvanced;
		return [batch.changesDeleted, batch.receiptsDeleted, batch.tombstonesDeleted].some(
			(count) => count >= batchSize
		);
	};
	/** Each runs one batch and returns whether there can be more. Versions go before their changes. */
	const steps: readonly (() => Promise<boolean>)[] = [
		() => removeContent(removeForgottenVersions(database, serverNow, batchSize)),
		() => removeContent(deleteChanges(database, CHANGES_OF_GONE_VERSIONS, batchSize)),
		() => removeContent(deleteChanges(database, CHANGES_BEFORE_DELETION, batchSize)),
		() => prune('user'),
		() => prune('household')
	];
	const deadline = Date.now() + TIME_LIMIT_MS;
	let batches = 0;
	for (const step of steps) {
		let hasMore = true;
		while (hasMore) {
			if (batches >= MAX_BATCHES || Date.now() >= deadline) {
				return { serverNow, ...total, complete: false };
			}
			batches += 1;
			hasMore = await step();
		}
	}
	return { serverNow, ...total, complete: true };
};
