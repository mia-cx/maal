/**
 * Pull-only household changes: rows that belong to a member's user audience, and that the member's
 * households receive read-only (spec §5.5, §8.7).
 */
import { uuidv7 } from 'uuidv7';

import { CURRENT_SCHEMA_VERSION } from '$lib/domain/contracts/versions.js';
import type { HouseholdSyncChange } from '$lib/sync/household-contracts.js';

import { commitGuardSql, type CommitGuard } from './d1-snapshot.js';

export interface SharedEntity {
	readonly entityKind: HouseholdSyncChange['entityKind'];
	readonly entityId: string;
	readonly revision: number;
	readonly aggregate: unknown;
}

const SHARED_GROUP = 'shared';

/**
 * Statements that append `entities` to each household's changes and move its latest sequence. Put
 * them in the batch that commits the rows, so a household never misses one. With `onlyIf`, they do
 * nothing unless that guard holds when they run.
 */
export const sharedChangeStatements = (
	database: D1Database,
	input: {
		readonly onlyIf?: CommitGuard;
		readonly entities: readonly SharedEntity[];
		readonly householdIds: readonly string[];
		readonly actorUserId: string;
		readonly deviceId: string;
		readonly occurredAt: string;
		readonly receivedAt: string;
	}
): D1PreparedStatement[] => {
	const guard = commitGuardSql(input.onlyIf ? [input.onlyIf] : []);
	return input.householdIds.flatMap((householdId) =>
		input.entities.flatMap(({ entityKind, entityId, revision, aggregate }) => {
			const mutationId = uuidv7();
			return [
				database
					.prepare(
						`INSERT INTO sync_changes
						 (mutation_id, actor_user_id, origin_device_id, audience_kind, audience_id, entity_kind,
						  entity_id, conflict_group, operation, resulting_revision, occurred_at, received_at,
						  payload, tombstone_expires_at)
						 SELECT ?, ?, ?, 'household', ?, ?, ?, ?, 'upsert', ?, ?, ?, ?, NULL
						 WHERE 1 = 1${guard.sql}`
					)
					.bind(
						mutationId,
						input.actorUserId,
						input.deviceId,
						householdId,
						entityKind,
						entityId,
						SHARED_GROUP,
						revision,
						input.occurredAt,
						input.receivedAt,
						JSON.stringify({
							schemaVersion: CURRENT_SCHEMA_VERSION,
							payload: { conflictGroups: [SHARED_GROUP], aggregate }
						}),
						...guard.binds
					),
				database
					.prepare(
						`INSERT INTO sync_scope_state
						 (audience_kind, audience_id, bootstrap_generation, earliest_retained_sequence,
						  latest_sequence, updated_at)
						 SELECT 'household', ?, 1, 0, seq, ? FROM sync_changes WHERE mutation_id = ?
						 ON CONFLICT(audience_kind, audience_id) DO UPDATE SET
						  latest_sequence = excluded.latest_sequence, updated_at = excluded.updated_at`
					)
					.bind(householdId, input.receivedAt, mutationId)
			];
		})
	);
};

/** A bootstrap entry for a row the household receives read-only. */
export const sharedSnapshot = (
	entity: SharedEntity,
	input: { readonly sequence: number; readonly actorUserId: string; readonly at: string }
): HouseholdSyncChange => ({
	sequence: input.sequence,
	mutationId: uuidv7(),
	originDeviceId: uuidv7(),
	actorUserId: input.actorUserId,
	entityKind: entity.entityKind,
	entityId: entity.entityId,
	conflictGroups: [SHARED_GROUP],
	operation: 'upsert',
	resultingRevision: entity.revision,
	occurredAt: input.at as HouseholdSyncChange['occurredAt'],
	receivedAt: input.at as HouseholdSyncChange['receivedAt'],
	aggregate: entity.aggregate,
	tombstoneExpiresAt: null
});
