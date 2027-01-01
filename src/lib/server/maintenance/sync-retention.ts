import { JSON_IDS } from '$lib/server/sync/d1-snapshot.js';
import { recipeUnplannedSql, versionUnnamedSql } from '$lib/server/sync/recipe-versions.js';

import { BATCH_SIZE, runInBatches } from './batches.js';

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
	/** False when the time was up first, or a step failed. The next run goes on from there. */
	readonly complete: boolean;
}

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
 * Deletes the versions of recipes that were deleted for good, once no meal needs the recipe, except the
 * ones a check-in names. D1 knew such a recipe, and has no row for it any more. A version can arrive shortly before an edit
 * that brings its recipe back (spec §8.5), so one from the past day waits.
 */
const removeForgottenVersions = async (
	database: D1Database,
	now: string,
	batchSize: number
): Promise<number> => {
	const dayAgo = new Date(Date.parse(now) - DAY_MS).toISOString();
	// Materialized, so each recipe is checked once and not again for every version it has.
	const forgotten = (columns: string) =>
		`WITH gone AS MATERIALIZED (
		  SELECT DISTINCT recipe_id FROM recipe_versions
		  WHERE NOT EXISTS (SELECT 1 FROM recipes WHERE id = recipe_versions.recipe_id)
		 ), forgotten AS MATERIALIZED (
		  SELECT recipe_id FROM gone WHERE EXISTS (SELECT 1 FROM sync_entity_versions
		   WHERE audience_kind = 'user' AND entity_kind = 'recipe' AND entity_id = gone.recipe_id
		   AND audience_id = (SELECT owner_user_id FROM recipe_versions
		    WHERE recipe_id = gone.recipe_id LIMIT 1))
		  AND ${recipeUnplannedSql('gone.recipe_id')}
		 )
		 SELECT ${columns} FROM forgotten CROSS JOIN recipe_versions v ON v.recipe_id = forgotten.recipe_id
		 WHERE ${versionUnnamedSql('v.id')} AND NOT EXISTS (SELECT 1 FROM sync_changes WHERE entity_kind = 'recipeVersion'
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
 * Changes from before a deletion of their record. A device that missed them only needs that deletion,
 * which comes later in the log, so no floor moves. It goes by the log and not by the tombstone, because
 * a record that came back has none, while its old content must go all the same.
 */
const CHANGES_BEFORE_DELETION = `SELECT DISTINCT c.seq FROM sync_changes d
	CROSS JOIN sync_changes c ON c.entity_kind = d.entity_kind AND c.entity_id = d.entity_id
	WHERE d.audience_kind IN ('user', 'household') AND d.tombstone_expires_at IS NOT NULL
	AND c.seq < d.seq AND c.audience_kind = d.audience_kind AND c.audience_id = d.audience_id`;

/**
 * Removes what sync no longer needs: first what still holds records that were deleted for good, then
 * edits after 90 days, and deletions and receipts after a year.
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
	const complete = await runInBatches(
		[
			// Versions go before the changes that carried them.
			{
				name: 'forgotten_versions',
				run: () => removeContent(removeForgottenVersions(database, serverNow, batchSize))
			},
			{
				name: 'changes_of_gone_versions',
				run: () => removeContent(deleteChanges(database, CHANGES_OF_GONE_VERSIONS, batchSize))
			},
			{
				name: 'changes_before_deletion',
				run: () => removeContent(deleteChanges(database, CHANGES_BEFORE_DELETION, batchSize))
			},
			{ name: 'user_retention', run: () => prune('user') },
			{ name: 'household_retention', run: () => prune('household') }
		],
		{ minutes: 5, batches: 1_500 }
	);
	return { serverNow, ...total, complete };
};
