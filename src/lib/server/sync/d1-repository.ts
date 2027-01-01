import { uuidv7 } from 'uuidv7';

import { CURRENT_SCHEMA_VERSION } from '$lib/domain/contracts/versions.js';
import { sameRecipeContent } from '$lib/domain/meals/recipe-following.js';
import {
	DEFAULT_STALENESS_THRESHOLD_MINUTES,
	isRecentEdit
} from '$lib/domain/household/staleness.js';
import {
	isRecipeAggregate,
	type RecipeAggregate,
	type StoredRecipe
} from '$lib/domain/recipes/schema.js';
import {
	byEffect,
	justAfter,
	newestContentVersion,
	recipeVersion,
	type RecipeVersion
} from '$lib/domain/recipes/versions.js';
import {
	CATALOG_ROW_NOT_EDITABLE,
	PART_ID_REPEATED,
	RECIPE_NOT_OWNED,
	RECIPE_VERSION_IMMUTABLE,
	RECORD_NOT_OWNED,
	RECORD_NOT_STORABLE,
	REFERENCE_MISSING,
	USER_SYNC_ENTITY_KINDS,
	type MutationReceipt,
	type SyncChange,
	type SyncMutation,
	type UserSyncEntityKind
} from '$lib/sync/contracts.js';
import {
	USER_SYNC_ENTITY_DESCRIPTORS,
	decodeUserSyncAggregate,
	type UserSyncEntityDescriptor
} from '$lib/sync/user-entities.js';
import { pruneSyncRetentionBatch } from '$lib/server/maintenance/sync-retention.js';

import {
	isCatalogEntityKind,
	type CatalogRow,
	type UserFoodPreference
} from '$lib/domain/taxonomy/schema.js';

import {
	CATALOG_TABLES,
	CATALOG_TABLE_COLUMNS,
	KEPT_FOOD_SQL,
	activeHouseholdIds,
	catalogRowFromD1,
	namesMadeUpId,
	refuseCatalogWrite
} from './catalog.js';
import {
	COMMIT_RACED,
	JSON_IDENTITIES,
	JSON_IDS,
	MAX_COMMIT_ATTEMPTS,
	assertIdentifier,
	camelize,
	commitGuardSql,
	entityHeadSql,
	groupBy,
	heldManifestKeys,
	identitiesJson,
	kindLiteral,
	listHeldIdentities,
	markReinstated,
	queryAll,
	readCommitGuard,
	readSidecars,
	type CommitGuard,
	type CommitResult,
	type EntityIdentity
} from './d1-snapshot.js';
import { ServerSyncUnavailable, refusalAfter, requireBasis } from './errors.js';
import {
	guardsHold,
	insertOnce,
	ownPartsGuards,
	ownedRowGuard,
	partStatements,
	pickSnake,
	repeatsPartId,
	underStoredId,
	upsertOwned,
	withStoredId,
	type RowOwner
} from './owned-rows.js';
import {
	ACTIVE_MEMBERSHIPS_SQL,
	VERSION_HEAD_SQL,
	householdsReceivingRecipe,
	readRecipeVersions,
	recipeUnplannedSql,
	recipeVersionFromRow,
	recipeVersionRow,
	sharedVersionStatements,
	versionUnnamedSql
} from './recipe-versions.js';
import { incomingWinsHistoricalConflict, winsMerge, type WinningClock } from './reconciliation.js';
import { sharedChangeStatements } from './shared-changes.js';
import {
	syncEntityKey,
	type ServerBootstrapPage,
	type ServerBootstrapPageRequest,
	type ServerSyncPage,
	type ServerSyncScopeState,
	type UserSyncRepository
} from './repository.js';

interface ScopeRow {
	bootstrap_generation: number;
	earliest_retained_sequence: number;
	latest_sequence: number;
}

interface ChangeRow {
	seq: number;
	mutation_id: string;
	origin_device_id: string;
	entity_kind: string;
	entity_id: string;
	conflict_group: string;
	operation: 'upsert' | 'delete';
	resulting_revision: number;
	occurred_at: string;
	received_at: string;
	payload: string;
	tombstone_expires_at: string | null;
}

interface ReceiptRow {
	mutation_id: string;
	entity_id: string;
	status: 'accepted' | 'rejected';
	sequence: number | null;
	resulting_revision: number | null;
	error_code: string | null;
}

interface ActiveTombstoneRow {
	payload: string;
}

interface VersionRow {
	conflict_group: string;
	revision: number;
	last_sequence: number;
	winning_occurred_at: string;
	winning_origin_device_id: string;
	winning_mutation_id: string;
	winning_actor_user_id: string | null;
	winning_received_at: string | null;
}

interface StoredChangePayload {
	schemaVersion: 1;
	payload: { conflictGroups: string[]; aggregate: unknown; reinstated?: true };
}

const USER_TABLES = {
	...CATALOG_TABLES,
	userFoodPreference: 'user_food_preferences',
	userFoodDisplayPreference: 'user_food_display_overrides',
	userUnitDisplayPreference: 'user_unit_display_overrides'
} as const;

const USER_TABLE_COLUMNS = {
	...CATALOG_TABLE_COLUMNS,
	userFoodPreference: [
		'id',
		'workosUserId',
		'foodId',
		'foodName',
		'foodHouseholdId',
		'preference',
		'reason',
		'schemaVersion',
		'revision',
		'createdAt',
		'updatedAt',
		'deletedAt'
	],
	userFoodDisplayPreference: [
		'id',
		'workosUserId',
		'foodId',
		'locale',
		'preferredFoodAliasId',
		'preferredMeasureUnitId',
		'preferredMeasureBaseUnitId',
		'schemaVersion',
		'revision',
		'createdAt',
		'updatedAt',
		'deletedAt'
	],
	userUnitDisplayPreference: [
		'id',
		'workosUserId',
		'baseUnitId',
		'locale',
		'preferredUnitId',
		'preferredUnitAliasId',
		'schemaVersion',
		'revision',
		'createdAt',
		'updatedAt',
		'deletedAt'
	]
} as const satisfies Record<keyof typeof USER_TABLES, readonly string[]>;

const RECIPE_PARENT_COLUMNS = [
	'id',
	'ownerUserId',
	'savedFromHouseholdId',
	'title',
	'description',
	'imageUrl',
	'prepTimeMinutes',
	'cookTimeMinutes',
	'totalTimeMinutes',
	'yield',
	'sourceYieldText',
	'sourceDatePublished',
	'sourceDateModified',
	'sourceLanguage',
	'sourceUrl',
	'sourceSiteName',
	'sourceAuthorName',
	'sourcePublisherName',
	'sourceIsBasedOnUrl',
	'sourceImportedAt',
	'sourceHtmlHash',
	'sourceRatingValue',
	'sourceRatingCount',
	'sourceReviewCount',
	'sourceClaimedMinutes',
	'parseConfidence',
	'ingredientConfidence',
	'instructionConfidence',
	'nutritionConfidence',
	'userNotes',
	'schemaVersion',
	'revision',
	'createdAt',
	'updatedAt',
	'deletedAt'
] as const;

const decodeStoredPayload = (encoded: string): StoredChangePayload => {
	const value: unknown = JSON.parse(encoded);
	if (
		typeof value !== 'object' ||
		value === null ||
		(value as { schemaVersion?: unknown }).schemaVersion !== CURRENT_SCHEMA_VERSION
	)
		throw new TypeError('Unsupported persisted sync payload.');
	const payload = (value as { payload?: unknown }).payload;
	if (typeof payload !== 'object' || payload === null)
		throw new TypeError('Malformed persisted sync payload.');
	const candidate = payload as {
		conflictGroups?: unknown;
		aggregate?: unknown;
		reinstated?: unknown;
	};
	if (
		!Array.isArray(candidate.conflictGroups) ||
		!candidate.conflictGroups.every((group) => typeof group === 'string')
	) {
		throw new TypeError('Malformed persisted conflict groups.');
	}
	return {
		schemaVersion: 1,
		payload: {
			conflictGroups: candidate.conflictGroups,
			aggregate: candidate.aggregate,
			...(candidate.reinstated === true ? { reinstated: true as const } : {})
		}
	};
};

const changeFromRow = (row: ChangeRow): SyncChange => {
	const stored = decodeStoredPayload(row.payload);
	return {
		sequence: row.seq,
		mutationId: row.mutation_id,
		originDeviceId: row.origin_device_id,
		entityKind: row.entity_kind as UserSyncEntityKind,
		entityId: row.entity_id,
		conflictGroups: stored.payload.conflictGroups as [string, ...string[]],
		operation: row.operation,
		resultingRevision: row.resulting_revision,
		occurredAt: row.occurred_at as `${string}Z`,
		receivedAt: row.received_at as `${string}Z`,
		aggregate: stored.payload.aggregate,
		tombstoneExpiresAt: row.tombstone_expires_at as `${string}Z` | null,
		...(stored.payload.reinstated ? { reinstated: true as const } : {})
	};
};

const receiptFromRow = (row: ReceiptRow, duplicate = false): MutationReceipt => {
	if (row.status === 'accepted' && row.sequence !== null && row.resulting_revision !== null) {
		return {
			mutationId: row.mutation_id,
			status: duplicate ? 'duplicate' : 'accepted',
			sequence: row.sequence,
			resultingRevision: row.resulting_revision
		};
	}
	return {
		mutationId: row.mutation_id,
		status: 'rejected',
		sequence: null,
		resultingRevision: null,
		errorCode: row.error_code ?? 'rejected'
	};
};

const rejectMutation = async (
	database: D1Database,
	workosUserId: string,
	mutation: SyncMutation,
	receivedAt: string,
	errorCode: string
): Promise<MutationReceipt> => {
	const retainUntil = new Date(Date.parse(receivedAt) + 365 * 86_400_000).toISOString();
	const remembered = database
		.prepare(
			`INSERT INTO sync_mutation_receipts
			 (mutation_id, audience_kind, audience_id, entity_kind, entity_id, status, sequence,
			  resulting_revision, error_code, created_at, retain_until)
			 VALUES (?, 'user', ?, ?, ?, 'rejected', NULL, NULL, ?, ?, ?)`
		)
		.bind(
			mutation.mutationId,
			workosUserId,
			mutation.entityKind,
			mutation.entityId,
			errorCode,
			receivedAt,
			retainUntil
		);
	if (errorCode !== REFERENCE_MISSING) await remembered.run();
	return {
		mutationId: mutation.mutationId,
		status: 'rejected',
		sequence: null,
		resultingRevision: null,
		errorCode
	};
};

const mergeRecipe = (
	currentInput: unknown | null,
	incomingInput: unknown,
	acceptedGroups: readonly string[],
	revision: number,
	clock: WinningClock
): StoredRecipe => {
	const incoming = incomingInput as StoredRecipe;
	const current = currentInput as StoredRecipe | null;
	// A device that was offline can still move a recipe to the bin that was deleted for good since.
	if (current !== null && !isRecipeAggregate(current) && incoming.deletedAt !== null) {
		return { ...current, revision, updatedAt: clock.occurredAt };
	}
	if (current === null || !isRecipeAggregate(current) || !isRecipeAggregate(incoming)) {
		return { ...incoming, revision, updatedAt: clock.occurredAt };
	}
	const next: Record<string, unknown> = { ...current };
	const incomingRecord: Record<string, unknown> = { ...incoming };
	const header = [
		'savedFromHouseholdId',
		'title',
		'description',
		'imageUrl',
		'prepTimeMinutes',
		'cookTimeMinutes',
		'totalTimeMinutes',
		'yield',
		'sourceYieldText',
		'sourceClaimedMinutes',
		'sourceDatePublished',
		'sourceDateModified',
		'sourceLanguage',
		'sourceUrl',
		'sourceSiteName',
		'sourceAuthorName',
		'sourcePublisherName',
		'sourceIsBasedOnUrl',
		'sourceImportedAt',
		'sourceHtmlHash',
		'sourceRatingValue',
		'sourceRatingCount',
		'sourceReviewCount',
		'parseConfidence',
		'ingredientConfidence',
		'instructionConfidence',
		'nutritionConfidence',
		'userNotes',
		'searchTokens'
	];
	const groupFields: Record<string, readonly string[]> = {
		header,
		ingredients: ['ingredients'],
		instructions: ['instructions', 'instructionEvents'],
		appliances: ['applianceRequirements'],
		classifications: ['classifications'],
		media: ['media'],
		nutrition: ['nutritionFacts'],
		deletion: ['deletedAt']
	};
	for (const group of acceptedGroups) {
		for (const field of groupFields[group] ?? header) next[field] = incomingRecord[field];
	}
	const clocks = { ...current.conflictClocks };
	for (const group of acceptedGroups) clocks[group] = clock;
	const updatedAt = clock.occurredAt;
	return { ...next, revision, updatedAt, conflictClocks: clocks } as unknown as StoredRecipe;
};

/**
 * True when a device empties its bin after 30 days, but someone used the recipe since it went in: they
 * restored it, moved it to the bin again later, or changed it while D1 didn't know that it was in a bin.
 * The commit's head guard keeps that answer true until the purge lands.
 */
const emptiesOldBin = async (
	database: D1Database,
	workosUserId: string,
	incoming: StoredRecipe,
	current: StoredRecipe | null,
	versions: readonly VersionRow[]
): Promise<boolean> => {
	if (isRecipeAggregate(incoming) || incoming.purgeReason !== 'recovery_expired') return false;
	if (current === null || !isRecipeAggregate(current)) return false;
	if (current.deletedAt === incoming.deletedAt) return false;
	if (current.deletedAt !== null) return true;
	const binnedAt = Date.parse(incoming.deletedAt ?? '');
	const unchanged = versions.every((version) =>
		[version.winning_occurred_at, version.winning_received_at ?? version.winning_occurred_at].every(
			(instant) => Date.parse(instant) <= binnedAt
		)
	);
	if (!unchanged) return true;
	// D1 knew this deletion or a later one, and the recipe is here all the same. So it was restored since,
	// whatever the clocks say. An earlier one belongs to a trip to the bin that is over.
	const deletion = await database
		.prepare(
			`SELECT 1 FROM sync_changes WHERE entity_kind = 'recipe' AND entity_id = ?
			 AND audience_kind = 'user' AND audience_id = ? AND operation = 'delete'
			 AND occurred_at >= ? LIMIT 1`
		)
		.bind(incoming.id, workosUserId, incoming.deletedAt)
		.first();
	return deletion !== null;
};

/**
 * True when `column` names a version of the purged recipe bound to `?1`, owned by the user bound to
 * `?2`, while no meal references the recipe and no check-in names the version (spec §5.2). A purge
 * deletes those versions in its own batch, so a meal or check-in that commits first keeps them.
 */
const unreferencedVersionSql = (
	column: string
): string => `${column} IN (SELECT id FROM recipe_versions WHERE recipe_id = ?1 AND owner_user_id = ?2)
	AND ${recipeUnplannedSql('?1')} AND ${versionUnnamedSql(column)}`;

const normalizedStatements = (
	database: D1Database,
	workosUserId: string,
	entityKind: UserSyncEntityKind,
	aggregate: Record<string, unknown>
): D1PreparedStatement[] => {
	if (entityKind === 'recipeVersion') {
		return [insertOnce(database, 'recipe_versions', recipeVersionRow(aggregate))];
	}
	if (entityKind !== 'recipe') {
		return [
			upsertOwned(
				database,
				USER_TABLES[entityKind],
				pickSnake(aggregate, USER_TABLE_COLUMNS[entityKind]),
				Object.keys(rowOwner(workosUserId, entityKind))
			)
		];
	}
	if ('purgedAt' in aggregate) {
		const recipeId = String(aggregate.id);
		return [
			database
				.prepare('DELETE FROM recipes WHERE id = ? AND owner_user_id = ?')
				.bind(recipeId, workosUserId),
			database
				.prepare(
					`DELETE FROM sync_entity_versions WHERE audience_kind = 'user' AND audience_id = ?2
					 AND entity_kind = 'recipeVersion' AND ${unreferencedVersionSql('sync_entity_versions.entity_id')}`
				)
				.bind(recipeId, workosUserId),
			database
				.prepare(
					`DELETE FROM recipe_versions WHERE ${unreferencedVersionSql('recipe_versions.id')}`
				)
				.bind(recipeId, workosUserId)
		];
	}
	return [
		upsertOwned(database, 'recipes', pickSnake(aggregate, RECIPE_PARENT_COLUMNS), [
			'owner_user_id'
		]),
		...partStatements(database, 'recipe', { owner_user_id: workosUserId }, aggregate)
	];
};

/** What a stored row of this kind holds when it is the user's to change. */
const rowOwner = (workosUserId: string, entityKind: UserSyncEntityKind): RowOwner =>
	isCatalogEntityKind(entityKind)
		? { submitted_by_user_id: workosUserId, household_id: null, status: 'in_review' }
		: { [entityTable(entityKind)[1]]: workosUserId };

/**
 * Hold while every row this record writes is new or the user's own (spec §8.1). A recipe is also
 * someone else's while a version of theirs remains, which it does after a purge if meals show it.
 */
const ownershipGuards = (
	workosUserId: string,
	entityKind: UserSyncEntityKind,
	aggregate: Record<string, unknown>
): CommitGuard[] => {
	const owner = rowOwner(workosUserId, entityKind);
	const id = String(aggregate.id);
	const recipeGuards = (recipeId: string) => [
		ownedRowGuard('recipes', recipeId, owner),
		ownedRowGuard('recipe_versions', recipeId, owner, 'recipe_id')
	];
	if (entityKind === 'recipe') return [...recipeGuards(id), ...ownPartsGuards('recipe', aggregate)];
	return [
		ownedRowGuard(entityTable(entityKind)[0], id, owner),
		...(entityKind === 'recipeVersion' ? recipeGuards(String(aggregate.recipeId)) : [])
	];
};

const notOwnedCode = (entityKind: UserSyncEntityKind): string => {
	if (isCatalogEntityKind(entityKind)) return CATALOG_ROW_NOT_EDITABLE;
	return entityKind === 'recipe' || entityKind === 'recipeVersion'
		? RECIPE_NOT_OWNED
		: RECORD_NOT_OWNED;
};

const scopeState = async (
	database: D1Database,
	workosUserId: string
): Promise<ServerSyncScopeState> => {
	const row = await database
		.prepare(
			`SELECT bootstrap_generation, earliest_retained_sequence, latest_sequence
		 FROM sync_scope_state WHERE audience_kind = 'user' AND audience_id = ?`
		)
		.bind(workosUserId)
		.first<ScopeRow>();
	return row
		? {
				retainedFloor: row.earliest_retained_sequence,
				latestSequence: row.latest_sequence,
				bootstrapGeneration: row.bootstrap_generation
			}
		: { retainedFloor: 0, latestSequence: 0, bootstrapGeneration: 1 };
};

const readVersions = async (
	database: D1Database,
	workosUserId: string,
	entityKind: UserSyncEntityKind,
	entityId: string
): Promise<VersionRow[]> =>
	(
		await database
			.prepare(
				`SELECT conflict_group, revision, last_sequence, winning_occurred_at,
	        winning_origin_device_id, winning_mutation_id, winning_actor_user_id, winning_received_at
	 FROM sync_entity_versions
	 WHERE audience_kind = 'user' AND audience_id = ? AND entity_kind = ? AND entity_id = ?`
			)
			.bind(workosUserId, entityKind, entityId)
			.all<VersionRow>()
	).results;

/**
 * What D1 holds for this record now. Its last change says so while the log still has it. Only that one
 * counts: a deletion stays in the log for longer than the edits that came after it.
 */
const readCurrentAggregate = async (
	database: D1Database,
	workosUserId: string,
	entityKind: UserSyncEntityKind,
	entityId: string
): Promise<unknown | null> => {
	const row = await database
		.prepare(`SELECT payload FROM sync_changes WHERE seq = ${ENTITY_HEAD_SQL}`)
		.bind(workosUserId, entityKind, entityId)
		.first<{ payload: string }>();
	if (row) return decodeStoredPayload(row.payload).payload.aggregate;
	const [stored] = await readSnapshotChanges(database, workosUserId, [{ entityKind, entityId }]);
	return stored?.aggregate ?? null;
};

const conflictClocks = (versions: readonly VersionRow[]) =>
	Object.fromEntries(
		versions.map((version) => [
			version.conflict_group,
			{
				occurredAt: version.winning_occurred_at,
				originDeviceId: version.winning_origin_device_id,
				mutationId: version.winning_mutation_id
			}
		])
	);

/** The normalized table and owner column that hold a user entity kind's current row. */
const entityTable = (kind: UserSyncEntityKind): readonly [table: string, owner: string] =>
	kind === 'recipe'
		? ['recipes', 'owner_user_id']
		: kind === 'recipeVersion'
			? ['recipe_versions', 'owner_user_id']
			: [USER_TABLES[kind], isCatalogEntityKind(kind) ? 'submitted_by_user_id' : 'workos_user_id'];

export type UserEntityIdentity = EntityIdentity<UserSyncEntityKind>;

const audience = (workosUserId: string) => ({ kind: 'user' as const, id: workosUserId });

/**
 * SQL that is true when the user still holds a readable aggregate for the version row `v`: a
 * normalized row, a retained recipe change, or a tombstone change. `?1` must bind the user ID.
 */
const HELD_ENTITY_SQL = `(
	CASE v.entity_kind ${USER_SYNC_ENTITY_KINDS.map((kind) => {
		const [table, owner] = entityTable(kind);
		return `WHEN ${kindLiteral(kind)} THEN EXISTS (SELECT 1 FROM ${assertIdentifier(table)} r
			WHERE r.id = v.entity_id AND r.${assertIdentifier(owner)} = ?1)`;
	}).join(' ')} ELSE 0 END
	OR (v.entity_kind = 'recipe' AND EXISTS (SELECT 1 FROM sync_changes c
		WHERE c.audience_kind = 'user' AND c.audience_id = ?1
		AND c.entity_kind = v.entity_kind AND c.entity_id = v.entity_id))
	OR EXISTS (SELECT 1 FROM sync_tombstones t JOIN sync_changes c ON c.seq = t.deletion_sequence
		WHERE t.audience_kind = 'user' AND t.audience_id = ?1
		AND t.entity_kind = v.entity_kind AND t.entity_id = v.entity_id)
)`;

/**
 * Reads the current snapshot change for each held identity in a fixed number of statements:
 * versions, one row query per kind, the recipe sidecars, and fallbacks for rows that are gone.
 * Identities the user does not hold are left out. Results keep the input order.
 */
const readSnapshotChanges = async (
	database: D1Database,
	workosUserId: string,
	identities: readonly UserEntityIdentity[]
): Promise<SyncChange[]> => {
	if (identities.length === 0) return [];
	const idsByKind = groupBy(identities, ({ entityKind }) => entityKind);
	const recipeIds = idsByKind.get('recipe')?.map(({ entityId }) => entityId) ?? [];
	const [versionRows, rowGroups, sidecars] = await Promise.all([
		queryAll<VersionRow & { entity_kind: UserSyncEntityKind; entity_id: string }>(
			database,
			`SELECT entity_kind, entity_id, conflict_group, revision, last_sequence, winning_occurred_at,
			 winning_origin_device_id, winning_mutation_id, winning_actor_user_id, winning_received_at
			 FROM sync_entity_versions
			 WHERE audience_kind = 'user' AND audience_id = ?
			 AND (entity_kind, entity_id) IN (${JSON_IDENTITIES})`,
			workosUserId,
			identitiesJson(identities)
		),
		Promise.all(
			[...idsByKind.entries()].map(async ([kind, group]) => {
				const [table, owner] = entityTable(kind as UserSyncEntityKind);
				const rows = await queryAll(
					database,
					`SELECT * FROM ${assertIdentifier(table)}
					 WHERE ${assertIdentifier(owner)} = ? AND id IN (${JSON_IDS})`,
					workosUserId,
					JSON.stringify(group.map(({ entityId }) => entityId))
				);
				return rows.map((row) => ({
					key: syncEntityKey(kind as UserSyncEntityKind, String(row.id)),
					row
				}));
			})
		),
		recipeIds.length > 0 ? readSidecars(database, 'recipe', recipeIds) : new Map()
	]);
	const versionsByKey = groupBy(versionRows, (row) =>
		syncEntityKey(row.entity_kind, row.entity_id)
	);
	const rowsByKey = new Map(rowGroups.flat().map(({ key, row }) => [key, row]));
	const missing = identities.filter(
		({ entityKind, entityId }) => !rowsByKey.has(syncEntityKey(entityKind, entityId))
	);
	const missingRecipes = missing.filter(({ entityKind }) => entityKind === 'recipe');
	const [latestRecipeRows, tombstoneRows] =
		missing.length === 0
			? [[], []]
			: await Promise.all([
					missingRecipes.length === 0
						? []
						: queryAll<{ entity_id: string; payload: string }>(
								database,
								`SELECT entity_id, payload, MAX(seq) AS seq FROM sync_changes
								 WHERE audience_kind = 'user' AND audience_id = ? AND entity_kind = 'recipe'
								 AND entity_id IN (${JSON_IDS})
								 GROUP BY entity_id`,
								workosUserId,
								JSON.stringify(missingRecipes.map(({ entityId }) => entityId))
							),
					queryAll<ChangeRow>(
						database,
						`SELECT c.* FROM sync_tombstones t
						 JOIN sync_changes c ON c.seq = t.deletion_sequence
						 WHERE t.audience_kind = 'user' AND t.audience_id = ?
						 AND (t.entity_kind, t.entity_id) IN (${JSON_IDENTITIES})`,
						workosUserId,
						identitiesJson(missing)
					)
				]);
	const latestRecipes = new Map(
		latestRecipeRows.map((row) => [
			syncEntityKey('recipe', row.entity_id),
			decodeStoredPayload(row.payload).payload.aggregate
		])
	);
	const tombstones = new Map(
		tombstoneRows.map((row) => [
			syncEntityKey(row.entity_kind as UserSyncEntityKind, row.entity_id),
			changeFromRow(row)
		])
	);

	const changes: SyncChange[] = [];
	for (const { entityKind, entityId } of identities) {
		const key = syncEntityKey(entityKind, entityId);
		const versions = versionsByKey.get(key);
		const row = rowsByKey.get(key);
		if (versions && row) {
			const clocks = conflictClocks(versions);
			changes.push(
				syntheticChange(
					entityKind,
					entityId,
					entityKind === 'recipe'
						? {
								...camelize(row),
								conflictClocks: clocks,
								searchTokens: [],
								...sidecars.get(entityId)
							}
						: entityKind === 'recipeVersion'
							? { ...recipeVersionFromRow(row), conflictClocks: clocks }
							: {
									...(isCatalogEntityKind(entityKind) ? catalogRowFromD1(row) : camelize(row)),
									conflictClocks: clocks
								},
					versions
				)
			);
		} else if (versions && latestRecipes.has(key)) {
			changes.push(syntheticChange(entityKind, entityId, latestRecipes.get(key), versions));
		} else if (tombstones.has(key)) {
			changes.push(tombstones.get(key)!);
		}
	}
	return changes;
};

const syntheticChange = (
	entityKind: UserSyncEntityKind,
	entityId: string,
	aggregate: unknown,
	versions: readonly VersionRow[]
): SyncChange => {
	const winner = versions.toSorted((left, right) => right.last_sequence - left.last_sequence)[0]!;
	const record = aggregate as { deletedAt?: string | null };
	return {
		sequence: winner.last_sequence,
		mutationId: winner.winning_mutation_id,
		originDeviceId: winner.winning_origin_device_id,
		entityKind,
		entityId,
		conflictGroups: versions.map(({ conflict_group }) => conflict_group) as [string, ...string[]],
		operation: record.deletedAt ? 'delete' : 'upsert',
		resultingRevision: Math.max(...versions.map(({ revision }) => revision)),
		occurredAt: winner.winning_occurred_at as `${string}Z`,
		receivedAt: (winner.winning_received_at ?? winner.winning_occurred_at) as `${string}Z`,
		aggregate,
		tombstoneExpiresAt: null
	};
};

const ENTITY_HEAD_SQL = entityHeadSql('user');

/**
 * The statements that record one accepted user mutation: its change, its group versions, the
 * scope's latest sequence, and its receipt. The change holds its payload only while the entity
 * head is still `head` and every guard holds; otherwise the NULL payload fails NOT NULL and rolls
 * the whole batch back.
 */
const acceptedChangeStatements = (
	database: D1Database,
	change: {
		readonly actorUserId: string;
		readonly receivedAt: string;
		readonly mutation: SyncMutation;
		readonly groups: readonly string[];
		readonly revision: number;
		readonly payload: string;
		readonly head: number;
		readonly guards: readonly CommitGuard[];
		readonly tombstoneExpiresAt: string | null;
	}
): D1PreparedStatement[] => {
	const { actorUserId, receivedAt, mutation, revision } = change;
	const guardSql = commitGuardSql(change.guards);
	const retainUntil = new Date(Date.parse(receivedAt) + 365 * 86_400_000).toISOString();
	return [
		database
			.prepare(
				`INSERT INTO sync_changes
				 (mutation_id, actor_user_id, origin_device_id, audience_kind, audience_id, entity_kind,
				  entity_id, conflict_group, operation, resulting_revision, occurred_at, received_at,
				  payload, tombstone_expires_at)
				 VALUES (?, ?, ?, 'user', ?, ?, ?, ?, ?, ?, ?, ?,
				  CASE WHEN ${ENTITY_HEAD_SQL} = ?${guardSql.sql} THEN ? END, ?)`
			)
			.bind(
				mutation.mutationId,
				actorUserId,
				mutation.originDeviceId,
				actorUserId,
				mutation.entityKind,
				mutation.entityId,
				change.groups.join(','),
				mutation.operation,
				revision,
				mutation.occurredAt,
				receivedAt,
				actorUserId,
				mutation.entityKind,
				mutation.entityId,
				change.head,
				...guardSql.binds,
				change.payload,
				change.tombstoneExpiresAt
			),
		...change.groups.map((group) =>
			database
				.prepare(
					`INSERT INTO sync_entity_versions
					 (audience_kind, audience_id, entity_kind, entity_id, conflict_group, revision,
					  last_sequence, winning_occurred_at, winning_origin_device_id, winning_mutation_id,
					  winning_actor_user_id, winning_received_at)
					 VALUES ('user', ?, ?, ?, ?, ?,
					  (SELECT seq FROM sync_changes WHERE mutation_id = ?), ?, ?, ?, ?, ?)
					 ON CONFLICT(audience_kind, audience_id, entity_kind, entity_id, conflict_group)
					 DO UPDATE SET revision = excluded.revision, last_sequence = excluded.last_sequence,
					  winning_occurred_at = excluded.winning_occurred_at,
					  winning_origin_device_id = excluded.winning_origin_device_id,
					  winning_mutation_id = excluded.winning_mutation_id,
					  winning_actor_user_id = excluded.winning_actor_user_id,
					  winning_received_at = excluded.winning_received_at`
				)
				.bind(
					actorUserId,
					mutation.entityKind,
					mutation.entityId,
					group,
					revision,
					mutation.mutationId,
					mutation.occurredAt,
					mutation.originDeviceId,
					mutation.mutationId,
					actorUserId,
					receivedAt
				)
		),
		database
			.prepare(
				`INSERT INTO sync_scope_state
				 (audience_kind, audience_id, bootstrap_generation, earliest_retained_sequence,
				  latest_sequence, updated_at)
				 VALUES ('user', ?, 1, 0, (SELECT seq FROM sync_changes WHERE mutation_id = ?), ?)
				 ON CONFLICT(audience_kind, audience_id) DO UPDATE SET
				  latest_sequence = excluded.latest_sequence, updated_at = excluded.updated_at`
			)
			.bind(actorUserId, mutation.mutationId, receivedAt),
		database
			.prepare(
				`INSERT INTO sync_mutation_receipts
				 (mutation_id, audience_kind, audience_id, entity_kind, entity_id, status, sequence,
				  resulting_revision, error_code, created_at, retain_until)
				 VALUES (?, 'user', ?, ?, ?, 'accepted',
				  (SELECT seq FROM sync_changes WHERE mutation_id = ?), ?, NULL, ?, ?)`
			)
			.bind(
				mutation.mutationId,
				actorUserId,
				mutation.entityKind,
				mutation.entityId,
				mutation.mutationId,
				revision,
				receivedAt,
				retainUntil
			)
	];
};

/**
 * A version a recipe commit still lacks: `recipe` is its content, or null for a deletion marker,
 * and it takes effect after `after`.
 */
interface UnversionedChange {
	readonly recipe: RecipeAggregate | null;
	readonly after: RecipeVersion | undefined;
}

/**
 * What a recipe commit from a writer that sends no version, such as an MCP tool, must version
 * (spec §5.2): the recipe when its content differs from the newest content version, or a deletion
 * marker when it deletes a recipe whose newest version is content. `versions` are in effect order.
 */
const unversionedToolChange = (
	recipe: RecipeAggregate,
	versions: readonly RecipeVersion[]
): UnversionedChange | null => {
	const live = recipe.deletedAt === null ? recipe : null;
	const newest = newestContentVersion(versions);
	const last = versions.at(-1);
	const needed =
		live === null
			? last !== undefined && last.recipe !== null
			: newest === undefined || !sameRecipeContent(newest.recipe, live);
	return needed ? { recipe: live, after: last } : null;
};

/**
 * What a device's recipe commit must version (spec §5.2). A device sends its versions ahead of
 * its recipe change, so its own edit is already versioned. Edits from two of the owner's devices
 * can still leave the recipe with content its newest version lacks: a merge by conflict group made
 * content no device versioned, or an older edit won by commit order. The same goes for a recipe that
 * came back: a purge can have deleted the versions its device sent before, and the newest one can be
 * from an edit that was refused. One that never had a version gets its first when its owner plans it.
 */
const unversionedDeviceChange = (
	recipe: RecipeAggregate,
	incoming: unknown,
	versions: readonly RecipeVersion[],
	cameBackFrom: 'bin' | 'purge' | null
): UnversionedChange | null => {
	const newest = newestContentVersion(versions);
	if (newest === undefined) {
		return cameBackFrom === 'purge' ? { recipe, after: versions.at(-1) } : null;
	}
	if (sameRecipeContent(newest.recipe, recipe)) return null;
	const mergedByGroup =
		!isRecipeAggregate(incoming as StoredRecipe) ||
		!sameRecipeContent(incoming as RecipeAggregate, recipe);
	const olderWon = versions.some(
		(version) => version.recipe !== null && sameRecipeContent(version.recipe, recipe)
	);
	return cameBackFrom !== null || mergedByGroup || olderWon ? { recipe, after: newest } : null;
};

/** Where a commit brings a recipe back from, or null when it was there already or stays deleted. */
const returnsFrom = (
	before: StoredRecipe | null,
	after: RecipeAggregate
): 'bin' | 'purge' | null => {
	if (before === null || before.deletedAt === null || after.deletedAt !== null) return null;
	return isRecipeAggregate(before) ? 'bin' : 'purge';
};

/** The version a recipe commit adds in its own batch, and what that batch must hold for it. */
interface CommittedVersion {
	/** The version to write, or null when the newest version already matches the recipe. */
	readonly version: { readonly mutation: SyncMutation; readonly aggregate: RecipeVersion } | null;
	readonly householdIds: readonly string[];
	readonly guards: readonly CommitGuard[];
}

type UserCommitInput = Parameters<UserSyncRepository['commit']>[0] & {
	/**
	 * Set by a writer that sends no version of its own, such as an MCP tool: a recipe commit then
	 * writes the version of the recipe it leaves in the same batch (spec §5.2).
	 */
	readonly versionsRecipe?: boolean;
	/** The sequence of the record's last change when the writer read it. See {@link requireBasis}. */
	readonly basedOn?: number;
};

export class D1UserSyncRepository implements UserSyncRepository {
	constructor(private readonly database: D1Database) {}

	readScopeState(workosUserId: string) {
		return scopeState(this.database, workosUserId);
	}

	async pull(workosUserId: string, after: number, limit: number): Promise<ServerSyncPage> {
		const rows = (
			await this.database
				.prepare(
					`SELECT * FROM sync_changes
			 WHERE audience_kind = 'user' AND audience_id = ? AND seq > ?
			 ORDER BY seq LIMIT ?`
				)
				.bind(workosUserId, after, limit + 1)
				.all<ChangeRow>()
		).results;
		// Read the floor after the rows, so it covers any change the nightly cleanup removed meanwhile.
		const state = await scopeState(this.database, workosUserId);
		const hasMore = rows.length > limit;
		const selected = rows.slice(0, limit);
		return {
			...state,
			changes: selected.map(changeFromRow),
			throughSequence: selected.at(-1)?.seq ?? Math.min(after, state.latestSequence),
			hasMore
		};
	}

	/** Reads the held aggregates for these identities, in input order, at a fixed statement cost. */
	readEntities(workosUserId: string, identities: readonly UserEntityIdentity[]) {
		return readSnapshotChanges(this.database, workosUserId, identities);
	}

	/** Reads every held aggregate of these kinds, in entity-key order. */
	async readEntitiesOfKinds(workosUserId: string, kinds: readonly UserSyncEntityKind[]) {
		const identities = await listHeldIdentities(
			this.database,
			audience(workosUserId),
			HELD_ENTITY_SQL,
			{ kinds }
		);
		return readSnapshotChanges(this.database, workosUserId, identities);
	}

	async bootstrap(
		workosUserId: string,
		page: ServerBootstrapPageRequest
	): Promise<ServerBootstrapPage> {
		// Read the watermark before the listing: a commit landing between them then
		// appears on the page instead of being skipped above throughSequence.
		const state = await scopeState(this.database, workosUserId);
		const identities = await listHeldIdentities<UserSyncEntityKind>(
			this.database,
			audience(workosUserId),
			HELD_ENTITY_SQL,
			{ afterEntityKey: page.afterEntityKey, limit: page.limit + 1 }
		);
		const authoritativeIds = await heldManifestKeys(
			this.database,
			audience(workosUserId),
			HELD_ENTITY_SQL,
			page.manifest
		);
		const selected = identities.slice(0, page.limit);
		const last = selected.at(-1);
		return {
			...state,
			aggregates: await markReinstated(
				this.database,
				audience(workosUserId),
				await readSnapshotChanges(this.database, workosUserId, selected)
			),
			authoritativeIds,
			nextEntityKey:
				identities.length > page.limit && last
					? syncEntityKey(last.entityKind, last.entityId)
					: null
		};
	}

	async commit(input: UserCommitInput): Promise<MutationReceipt> {
		return (await this.commitWithResult(input)).receipt;
	}

	/**
	 * Commits one mutation and returns the aggregate it stored. The merge base is read before the
	 * write batch, so the batch only applies while the entity head is unchanged; a concurrent
	 * commit makes it retry against the new head instead of overwriting the other edit.
	 */
	async commitWithResult(input: UserCommitInput): Promise<CommitResult> {
		return this.retryRaced(() => this.attemptCommit(input));
	}

	/** Runs `attempt` until it does not race, up to {@link MAX_COMMIT_ATTEMPTS} times. */
	private async retryRaced<A>(attempt: () => Promise<A | typeof COMMIT_RACED>): Promise<A> {
		for (let count = 1; count <= MAX_COMMIT_ATTEMPTS; count += 1) {
			const result = await attempt();
			if (result !== COMMIT_RACED) return result;
		}
		throw new ServerSyncUnavailable({
			code: 'commit_contention',
			message: 'The entity kept changing while this mutation was committed.'
		});
	}

	/** `recipe`, which forgets where it was saved from once that household is gone. */
	private async withSavedFrom(recipe: StoredRecipe): Promise<StoredRecipe> {
		if (!isRecipeAggregate(recipe) || recipe.savedFromHouseholdId === null) return recipe;
		const household = await this.database
			.prepare('SELECT 1 AS present FROM households WHERE household_id = ?')
			.bind(recipe.savedFromHouseholdId)
			.first();
		return household === null ? { ...recipe, savedFromHouseholdId: null } : recipe;
	}

	/**
	 * The name a preference is stored with, so its food stays known once its household is gone, and
	 * that household. A writer that sends none, such as an agent, doesn't take them away.
	 */
	private async keptFood({
		id,
		workosUserId,
		foodId,
		foodName,
		foodHouseholdId
	}: UserFoodPreference): Promise<Pick<UserFoodPreference, 'foodName' | 'foodHouseholdId'>> {
		const kept = await this.database
			.prepare(
				`SELECT * FROM (${KEPT_FOOD_SQL})
				 UNION ALL SELECT ?3, COALESCE(?4, (SELECT food_household_id FROM user_food_preferences
				  WHERE id = ?5 AND food_id = ?1 AND food_name = ?3)) WHERE ?3 IS NOT NULL
				 UNION ALL SELECT food_name, food_household_id FROM user_food_preferences
				  WHERE id = ?5 AND food_id = ?1
				 LIMIT 1`
			)
			.bind(foodId, workosUserId, foodName ?? null, foodHouseholdId ?? null, id)
			.first<{ foodName: string | null; foodHouseholdId: string | null }>();
		return kept ?? { foodName: null, foodHouseholdId: null };
	}

	/** True when another commit moved the entity head or a guard, or stored this mutation first. */
	private async raced(
		input: UserCommitInput,
		head: number,
		guards: readonly CommitGuard[]
	): Promise<boolean> {
		const guardSql = commitGuardSql(guards);
		const row = await this.database
			.prepare(
				`SELECT ${ENTITY_HEAD_SQL} AS head,
				 EXISTS (SELECT 1 FROM sync_mutation_receipts WHERE mutation_id = ?) AS stored,
				 (1${guardSql.sql}) AS guarded`
			)
			.bind(
				input.actorUserId,
				input.mutation.entityKind,
				input.mutation.entityId,
				input.mutation.mutationId,
				...guardSql.binds
			)
			.first<{ head: number; stored: number; guarded: number }>();
		return row !== null && (row.head !== head || row.stored === 1 || row.guarded === 0);
	}

	/** One commit of `input`; the batch also holds only while every guard in `held` does. */
	private async attemptCommit(
		input: UserCommitInput,
		held: readonly CommitGuard[] = []
	): Promise<CommitResult | typeof COMMIT_RACED> {
		const { mutationId, entityKind, entityId } = input.mutation;
		const existingReceipt = await this.database
			.prepare('SELECT * FROM sync_mutation_receipts WHERE mutation_id = ?')
			.bind(mutationId)
			.first<ReceiptRow>();
		if (existingReceipt) {
			const storedId = existingReceipt.entity_id;
			const receipt = withStoredId(receiptFromRow(existingReceipt, true), entityId, storedId);
			// A batch that committed but threw retries here; the write did land, so
			// return the stored aggregate instead of null.
			const aggregate =
				receipt.status === 'accepted' || receipt.status === 'duplicate'
					? await readCurrentAggregate(this.database, input.actorUserId, entityKind, storedId)
					: null;
			return { receipt, aggregate };
		}
		const descriptor: UserSyncEntityDescriptor = USER_SYNC_ENTITY_DESCRIPTORS[entityKind];
		const { mutation, merges, guards } = await underStoredId(
			this.database,
			entityTable(entityKind)[0],
			descriptor.uniqueKey,
			input.mutation
		);
		const result = await this.commitStored({ ...input, mutation }, merges, [...held, ...guards]);
		if (result === COMMIT_RACED) return result;
		return { ...result, receipt: withStoredId(result.receipt, entityId, mutation.entityId) };
	}

	/** One commit of a mutation that names its record by the ID D1 has it under, if it has it. */
	private async commitStored(
		input: UserCommitInput,
		merges: boolean,
		held: readonly CommitGuard[]
	): Promise<CommitResult | typeof COMMIT_RACED> {
		const { entityKind } = input.mutation;
		const rejected = async (code: string) => ({
			receipt: await rejectMutation(
				this.database,
				input.actorUserId,
				input.mutation,
				input.receivedAt,
				code
			),
			aggregate: null
		});

		const decodedIncoming = decodeUserSyncAggregate(
			input.mutation.entityKind,
			input.mutation.entityId,
			input.actorUserId,
			input.mutation.aggregate
		);
		const isVersion = input.mutation.entityKind === 'recipeVersion';
		const isRecipeCommit = input.mutation.entityKind === 'recipe';
		/** For a version that is stored already: fine when it is the same one, refused otherwise. */
		const alreadyStored = async () => {
			const receipt = await this.sameVersion(input, decodedIncoming.aggregate as RecipeVersion);
			return receipt ? { receipt, aggregate: null } : rejected(RECIPE_VERSION_IMMUTABLE);
		};
		if (isVersion) {
			const refusal = await this.refuseVersion(input, decodedIncoming.aggregate as RecipeVersion);
			if (refusal === RECIPE_VERSION_IMMUTABLE) return alreadyStored();
			if (refusal !== null) return rejected(refusal);
		}
		const content = isVersion
			? (decodedIncoming.aggregate as RecipeVersion).recipe
			: decodedIncoming.aggregate;
		if (content !== null && repeatsPartId(content as Record<string, unknown>)) {
			return rejected(PART_ID_REPEATED);
		}
		if (
			(isVersion || isRecipeCommit) &&
			content !== null &&
			isRecipeAggregate(content as StoredRecipe) &&
			(await namesMadeUpId(this.database, content as unknown as RecipeAggregate))
		) {
			return rejected(RECORD_NOT_STORABLE);
		}
		if (isCatalogEntityKind(entityKind)) {
			const refusal = await refuseCatalogWrite(
				this.database,
				entityKind,
				{ scopeKind: 'user', scopeId: input.actorUserId },
				decodedIncoming.aggregate as unknown as CatalogRow
			);
			if (refusal !== null) return rejected(refusal);
		}
		// Read the head before the tombstone: a deletion committing in between moves the head, so the
		// guarded batch retries and the revival decision sees it.
		const versions = await readVersions(
			this.database,
			input.actorUserId,
			input.mutation.entityKind,
			input.mutation.entityId
		);
		requireBasis(input.basedOn, versions);
		// The same version from another device landed since it was found missing.
		if (isVersion && versions.length > 0) return alreadyStored();
		// A version has no tombstone of its own. The one of an edit goes by its recipe's, like that edit, so
		// a refused edit leaves no version behind. A deletion marker is always welcome.
		const activeTombstone =
			isVersion && content === null
				? null
				: await this.database
						.prepare(
							`SELECT c.payload FROM sync_tombstones t
				 JOIN sync_changes c ON c.seq = t.deletion_sequence
				 WHERE t.audience_kind = 'user' AND t.audience_id = ? AND t.entity_kind = ?
				  AND t.entity_id = ? AND t.expires_at > ?`
						)
						.bind(
							input.actorUserId,
							isVersion ? 'recipe' : input.mutation.entityKind,
							isVersion
								? (decodedIncoming.aggregate as RecipeVersion).recipeId
								: input.mutation.entityId,
							input.receivedAt
						)
						.first<ActiveTombstoneRow>();
		let reinstated = false;
		if (activeTombstone && input.mutation.operation === 'upsert') {
			const deletedAggregate = decodeStoredPayload(activeTombstone.payload).payload.aggregate;
			const intentionalSoftDeleteRestore =
				input.mode === 'live' &&
				input.mutation.entityKind === 'recipe' &&
				input.mutation.conflictGroups.length === 1 &&
				input.mutation.conflictGroups[0] === 'deletion' &&
				isRecipeAggregate(deletedAggregate as StoredRecipe) &&
				isRecipeAggregate(decodedIncoming.aggregate as StoredRecipe) &&
				decodedIncoming.aggregate.deletedAt === null;
			if (!intentionalSoftDeleteRestore) {
				// User audiences have no household setting, so they use the default threshold.
				const recentEdit =
					decodedIncoming.aggregate.deletedAt === null &&
					// Made anew elsewhere, so it only has to be newer than the deletion.
					(merges ||
						isRecentEdit(
							input.mutation.occurredAt,
							input.receivedAt,
							DEFAULT_STALENESS_THRESHOLD_MINUTES
						));
				if (!recentEdit) return rejected('tombstoned_entity');
				reinstated = !isVersion;
			}
		}
		// A revived recipe takes the edit's deletion group too, so `deletedAt` clears.
		const mutationGroups =
			reinstated &&
			input.mutation.entityKind === 'recipe' &&
			!input.mutation.conflictGroups.includes('deletion')
				? [...input.mutation.conflictGroups, 'deletion']
				: [...input.mutation.conflictGroups];
		const versionByGroup = new Map(versions.map((version) => [version.conflict_group, version]));
		const happened = { ...input.mutation, receivedAt: input.receivedAt };
		const acceptedGroups =
			input.mode === 'live' && !merges
				? mutationGroups
				: mutationGroups.filter((group) => {
						const version = versionByGroup.get(group);
						if (merges) {
							return !version || winsMerge(happened, version);
						}
						return incomingWinsHistoricalConflict(
							version
								? {
										occurredAt: version.winning_occurred_at,
										originDeviceId: version.winning_origin_device_id,
										mutationId: version.winning_mutation_id
									}
								: null,
							input.mutation,
							DEFAULT_STALENESS_THRESHOLD_MINUTES
						);
					});
		if (acceptedGroups.length === 0) return rejected('historical_loser');

		const head = Math.max(0, ...versions.map(({ last_sequence }) => last_sequence));
		// Only a recipe merges into what D1 holds; every other kind takes the incoming aggregate.
		const current = !isRecipeCommit
			? null
			: await readCurrentAggregate(
					this.database,
					input.actorUserId,
					input.mutation.entityKind,
					input.mutation.entityId
				);
		if (
			isRecipeCommit &&
			(await emptiesOldBin(
				this.database,
				input.actorUserId,
				decodedIncoming.aggregate as unknown as StoredRecipe,
				current as StoredRecipe | null,
				versions
			))
		) {
			return rejected('historical_loser');
		}
		const revision = Math.max(0, ...versions.map(({ revision }) => revision)) + 1;
		const clock = {
			occurredAt: input.mutation.occurredAt,
			originDeviceId: input.mutation.originDeviceId,
			mutationId: input.mutation.mutationId
		};

		const result = isRecipeCommit
			? await this.withSavedFrom(
					mergeRecipe(current, decodedIncoming.aggregate, acceptedGroups, revision, clock)
				)
			: {
					...decodedIncoming.aggregate,
					...(entityKind === 'userFoodPreference' &&
						(await this.keptFood(decodedIncoming.aggregate as unknown as UserFoodPreference))),
					revision,
					updatedAt: input.mutation.occurredAt,
					conflictClocks: Object.fromEntries(acceptedGroups.map((group) => [group, clock]))
				};
		const decodedResult = decodeUserSyncAggregate(
			input.mutation.entityKind,
			input.mutation.entityId,
			input.actorUserId,
			result
		);
		// A version reaches every household whose recipe-following meals follow its recipe (spec §8.7).
		// A recipe commit adds the version its recipe still lacks in this batch, so the recipe never
		// commits without it (spec §5.2). A purge adds none: its batch deletes versions instead.
		const pushedVersion = isVersion ? (decodedResult.aggregate as RecipeVersion) : null;
		const committed =
			pushedVersion !== null
				? await this.shareVersion(input.actorUserId, pushedVersion.recipeId)
				: isRecipeCommit && isRecipeAggregate(decodedResult.aggregate as StoredRecipe)
					? await this.versionOfCommit(
							input,
							decodedResult.aggregate as RecipeAggregate,
							decodedIncoming.aggregate,
							returnsFrom(
								current as StoredRecipe | null,
								decodedResult.aggregate as RecipeAggregate
							)
						)
					: null;
		const added = committed?.version ?? null;
		// The submitter's households use a row while it is in review, too (spec §8.8).
		const catalogHouseholdIds = isCatalogEntityKind(entityKind)
			? await activeHouseholdIds(this.database, input.actorUserId)
			: [];
		const ownership = ownershipGuards(input.actorUserId, entityKind, decodedResult.aggregate);
		const guards: CommitGuard[] = [
			...ownership,
			...held,
			...(committed?.guards ?? []),
			// A household the submitter leaves before this commits must not receive the row.
			...(catalogHouseholdIds.length === 0
				? []
				: [
						{
							sql: ACTIVE_MEMBERSHIPS_SQL,
							binds: [input.actorUserId, JSON.stringify(catalogHouseholdIds)],
							value: catalogHouseholdIds.length
						}
					])
		];
		const tombstoneExpiresAt =
			input.mutation.operation === 'delete'
				? new Date(Date.parse(input.receivedAt) + 365 * 86_400_000).toISOString()
				: null;
		const statements = [
			this.database
				.prepare(
					`INSERT INTO users (workos_user_id, schema_version, revision, created_at, updated_at)
				 VALUES (?, 1, 1, ?, ?) ON CONFLICT(workos_user_id) DO NOTHING`
				)
				.bind(input.actorUserId, input.receivedAt, input.receivedAt),
			...normalizedStatements(
				this.database,
				input.actorUserId,
				entityKind,
				decodedResult.aggregate
			),
			...acceptedChangeStatements(this.database, {
				actorUserId: input.actorUserId,
				receivedAt: input.receivedAt,
				mutation: input.mutation,
				groups: acceptedGroups,
				revision,
				payload: JSON.stringify({
					schemaVersion: CURRENT_SCHEMA_VERSION,
					payload: {
						conflictGroups: acceptedGroups,
						aggregate: decodedResult.aggregate,
						...(reinstated ? { reinstated: true } : {})
					}
				}),
				head,
				guards,
				tombstoneExpiresAt
			}),
			this.database
				.prepare(
					`INSERT INTO sync_devices
				 (device_id, workos_user_id, created_at, last_seen_at, last_app_version, last_protocol_version)
				 VALUES (?, ?, ?, ?, 'v1', 1)
				 ON CONFLICT(device_id, workos_user_id) DO UPDATE SET last_seen_at = excluded.last_seen_at,
				  last_app_version = excluded.last_app_version, last_protocol_version = excluded.last_protocol_version`
				)
				.bind(input.deviceId, input.actorUserId, input.receivedAt, input.receivedAt)
		];
		if (tombstoneExpiresAt) {
			statements.push(
				this.database
					.prepare(
						`INSERT INTO sync_tombstones
				 (audience_kind, audience_id, entity_kind, entity_id, deletion_sequence, deleted_at,
				  expires_at, previous_server_ack)
				 VALUES ('user', ?, ?, ?, (SELECT seq FROM sync_changes WHERE mutation_id = ?), ?, ?, 1)
				 ON CONFLICT(audience_kind, audience_id, entity_kind, entity_id) DO UPDATE SET
				  deletion_sequence = excluded.deletion_sequence, deleted_at = excluded.deleted_at,
				  expires_at = excluded.expires_at, previous_server_ack = 1`
					)
					.bind(
						input.actorUserId,
						input.mutation.entityKind,
						input.mutation.entityId,
						input.mutation.mutationId,
						input.mutation.occurredAt,
						tombstoneExpiresAt
					)
			);
		} else {
			statements.push(
				this.database
					.prepare(
						`DELETE FROM sync_tombstones WHERE audience_kind = 'user' AND audience_id = ?
				 AND entity_kind = ? AND entity_id = ?`
					)
					.bind(input.actorUserId, input.mutation.entityKind, input.mutation.entityId)
			);
		}
		if (added !== null) {
			// The version is a new entity, so its head is 0; the recipe's change guards the batch.
			statements.push(
				...normalizedStatements(this.database, input.actorUserId, 'recipeVersion', added.aggregate),
				...acceptedChangeStatements(this.database, {
					actorUserId: input.actorUserId,
					receivedAt: input.receivedAt,
					mutation: added.mutation,
					groups: added.mutation.conflictGroups,
					revision: added.aggregate.revision,
					payload: JSON.stringify({
						schemaVersion: CURRENT_SCHEMA_VERSION,
						payload: { conflictGroups: added.mutation.conflictGroups, aggregate: added.aggregate }
					}),
					head: 0,
					guards: [],
					tombstoneExpiresAt: null
				})
			);
		}
		const shared = pushedVersion ?? added?.aggregate;
		statements.push(
			...sharedVersionStatements(this.database, {
				versions: shared === undefined ? [] : [shared],
				householdIds: committed?.householdIds ?? [],
				actorUserId: input.actorUserId,
				deviceId: input.deviceId,
				occurredAt: (added?.mutation ?? input.mutation).occurredAt,
				receivedAt: input.receivedAt
			})
		);
		if (isCatalogEntityKind(entityKind)) {
			statements.push(
				...sharedChangeStatements(this.database, {
					entities: [
						{
							entityKind,
							entityId: input.mutation.entityId,
							revision,
							aggregate: decodedResult.aggregate
						}
					],
					householdIds: catalogHouseholdIds,
					actorUserId: input.actorUserId,
					deviceId: input.deviceId,
					occurredAt: input.mutation.occurredAt,
					receivedAt: input.receivedAt
				})
			);
		}
		try {
			await this.database.batch(statements);
		} catch (error) {
			if (!(await guardsHold(this.database, ownership))) return rejected(notOwnedCode(entityKind));
			if (await this.raced(input, head, guards)) return COMMIT_RACED;
			const refusal = refusalAfter(error);
			if (refusal !== null) return rejected(refusal);
			throw error;
		}
		const receipt = await this.database
			.prepare('SELECT * FROM sync_mutation_receipts WHERE mutation_id = ?')
			.bind(input.mutation.mutationId)
			.first<ReceiptRow>();
		if (!receipt) throw new TypeError('The committed mutation has no receipt.');
		return { receipt: receiptFromRow(receipt), aggregate: decodedResult.aggregate };
	}

	/**
	 * The households a new version of `recipeId` reaches, and the guards that hold its batch while
	 * those are still the ones that receive it (spec §8.7). A member's departure copies the
	 * household's meals in the same batch that ends the membership, so a version listed for it before
	 * then never reaches it.
	 */
	private async shareVersion(actorUserId: string, recipeId: string): Promise<CommittedVersion> {
		return {
			version: null,
			...(await householdsReceivingRecipe(this.database, recipeId, actorUserId))
		};
	}

	/**
	 * The version a recipe commit writes in its own batch, so a lost response or a retry never
	 * leaves the recipe committed without it (spec §5.2). The batch holds only while no version of
	 * the recipe was written since this read; it races otherwise and decides again.
	 */
	private async versionOfCommit(
		input: UserCommitInput,
		recipe: RecipeAggregate,
		incoming: unknown,
		cameBackFrom: 'bin' | 'purge' | null
	): Promise<CommittedVersion> {
		const recipeId = input.mutation.entityId;
		const versionHead = await readCommitGuard(this.database, VERSION_HEAD_SQL, recipeId);
		const versions = (await readRecipeVersions(this.database, [recipeId])).toSorted(byEffect);
		const missing = input.versionsRecipe
			? unversionedToolChange(recipe, versions)
			: unversionedDeviceChange(recipe, incoming, versions, cameBackFrom);
		if (missing === null) return { version: null, householdIds: [], guards: [versionHead] };
		const effectiveAt =
			missing.after !== undefined && justAfter(missing.after.effectiveAt) > input.receivedAt
				? justAfter(missing.after.effectiveAt)
				: (input.receivedAt as `${string}Z`);
		const mutationId = uuidv7();
		const aggregate: RecipeVersion = {
			...recipeVersion({
				id: uuidv7(),
				recipeId,
				ownerUserId: input.actorUserId,
				effectiveAt,
				recipe: missing.recipe
			}),
			revision: 1,
			conflictClocks: {
				row: { occurredAt: effectiveAt, originDeviceId: input.mutation.originDeviceId, mutationId }
			}
		};
		const sharing = await this.shareVersion(input.actorUserId, recipeId);
		return {
			...sharing,
			version: {
				aggregate,
				mutation: {
					schemaVersion: CURRENT_SCHEMA_VERSION,
					mutationId,
					originDeviceId: input.mutation.originDeviceId,
					entityKind: 'recipeVersion',
					entityId: aggregate.id,
					conflictGroups: ['row'],
					operation: 'upsert',
					occurredAt: effectiveAt,
					aggregate
				}
			},
			guards: [versionHead, ...sharing.guards]
		};
	}

	/**
	 * Why a version push is refused, or null (spec §8.7): a version is never rewritten, only the
	 * owner of its recipe can version it, and what it holds is that recipe. A household's meals take
	 * their content from it.
	 */
	private async refuseVersion(
		input: UserCommitInput,
		version: RecipeVersion
	): Promise<string | null> {
		if (input.mutation.operation === 'delete') return RECIPE_VERSION_IMMUTABLE;
		if (
			version.recipe !== null &&
			(version.recipe.id !== version.recipeId || version.recipe.ownerUserId !== version.ownerUserId)
		) {
			return RECIPE_NOT_OWNED;
		}
		const row = await this.database
			.prepare(
				`SELECT EXISTS (SELECT 1 FROM recipe_versions WHERE id = ?1) AS stored,
				 EXISTS (SELECT 1 FROM recipes WHERE id = ?2 AND owner_user_id <> ?3)
				  OR EXISTS (SELECT 1 FROM recipe_versions WHERE recipe_id = ?2 AND owner_user_id <> ?3)
				  AS foreign_recipe`
			)
			.bind(version.id, version.recipeId, input.actorUserId)
			.first<{ stored: number; foreign_recipe: number }>();
		if (row?.stored === 1) return RECIPE_VERSION_IMMUTABLE;
		if (row?.foreign_recipe === 1) return RECIPE_NOT_OWNED;
		return null;
	}

	/**
	 * The receipt for a version the person's other device stored first: a duplicate when D1 holds the
	 * very same one, or null.
	 */
	private async sameVersion(
		{ actorUserId, mutation }: UserCommitInput,
		version: RecipeVersion
	): Promise<MutationReceipt | null> {
		if (mutation.operation === 'delete') return null;
		const content = ({ recipeId, ownerUserId, effectiveAt, recipe }: RecipeVersion) =>
			JSON.stringify([recipeId, ownerUserId, effectiveAt, recipe]);
		const stored = (await readRecipeVersions(this.database, [version.recipeId])).find(
			({ id }) => id === version.id
		);
		if (!stored || content(stored) !== content(version)) return null;
		const [head] = await readVersions(this.database, actorUserId, 'recipeVersion', version.id);
		return head
			? {
					mutationId: mutation.mutationId,
					status: 'duplicate',
					sequence: head.last_sequence,
					resultingRevision: head.revision
				}
			: null;
	}

	async prune(input: { now: string; changeCutoff: string }): Promise<void> {
		await pruneSyncRetentionBatch(this.database, {
			audienceKind: 'user',
			...input
		});
	}
}
