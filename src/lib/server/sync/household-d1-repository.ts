import { uuidv7 } from 'uuidv7';

import { CURRENT_SCHEMA_VERSION } from '$lib/domain/contracts/versions.js';
import type { Household } from '$lib/domain/household/contracts.js';
import {
	DEFAULT_STALENESS_THRESHOLD_MINUTES,
	isRecentEdit
} from '$lib/domain/household/staleness.js';
import { resolveMeal } from '$lib/domain/meals/recipe-following.js';
import {
	MEAL_CONTENT_GROUPS,
	MEAL_COPY_GROUPS,
	isLiveMeal,
	isMealAggregate,
	isRecipeFollowingMeal,
	type RecipeFollowingMeal,
	type StoredMeal
} from '$lib/domain/meals/schema.js';
import type { RecipeVersion } from '$lib/domain/recipes/versions.js';
import { isCatalogEntityKind, type CatalogRow } from '$lib/domain/taxonomy/schema.js';
import type { MutationReceipt } from '$lib/sync/contracts.js';
import {
	RECIPE_NOT_SHARED,
	type HouseholdSyncChange,
	type HouseholdSyncEntityKind,
	type HouseholdSyncMutation
} from '$lib/sync/household-contracts.js';
import { decodeHouseholdSyncAggregate } from '$lib/sync/household-entities.js';
import { pruneSyncRetentionBatch } from '$lib/server/maintenance/sync-retention.js';
import { shareMealPictureStatements } from '$lib/server/pictures/store.js';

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
	type EntityIdentity,
	type SqlValue
} from './d1-snapshot.js';
import { ServerSyncUnavailable } from './errors.js';
import {
	ACTIVE_MEMBER_SQL,
	VERSION_HEAD_SQL,
	loadMealResolution,
	readHouseholdRecipeVersions,
	readRecipeVersions,
	sharedVersionSnapshot,
	sharedVersionStatements
} from './recipe-versions.js';
import {
	CATALOG_TABLES,
	CATALOG_TABLE_COLUMNS,
	activeMemberIds,
	catalogRowFromD1,
	readHouseholdCatalog,
	refuseCatalogWrite,
	requireCatalogRows
} from './catalog.js';
import { incomingWinsHistoricalConflict, type WinningClock } from './reconciliation.js';
import { sharedSnapshot } from './shared-changes.js';
import {
	householdSyncEntityKey,
	type HouseholdServerBootstrapPage,
	type HouseholdServerBootstrapPageRequest,
	type HouseholdServerSyncPage,
	type HouseholdServerSyncScopeState,
	type HouseholdSyncRepository
} from './household-repository.js';

interface ScopeRow {
	bootstrap_generation: number;
	earliest_retained_sequence: number;
	latest_sequence: number;
}

interface ChangeRow {
	seq: number;
	mutation_id: string;
	actor_user_id: string;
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
	status: 'accepted' | 'rejected';
	sequence: number | null;
	resulting_revision: number | null;
	error_code: string | null;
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

const HOUSEHOLD_TABLES = {
	...CATALOG_TABLES,
	household: 'households',
	householdAppliance: 'household_appliances',
	householdFoodDisplayPreference: 'household_food_display_overrides',
	householdUnitDisplayPreference: 'household_unit_display_overrides'
} as const;

const HOUSEHOLD_TABLE_COLUMNS = {
	...CATALOG_TABLE_COLUMNS,
	household: [
		'householdId',
		'name',
		'locale',
		'timezone',
		'weekStartsOn',
		'defaultPlannedYield',
		'preferredDinnerTime',
		'stalenessThresholdMinutes',
		'createdByUserId',
		'schemaVersion',
		'revision',
		'createdAt',
		'updatedAt',
		'deletedAt'
	],
	householdAppliance: [
		'id',
		'householdId',
		'appliance',
		'available',
		'notes',
		'schemaVersion',
		'revision',
		'createdAt',
		'updatedAt',
		'deletedAt'
	],
	householdFoodDisplayPreference: [
		'id',
		'householdId',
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
	householdUnitDisplayPreference: [
		'id',
		'householdId',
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
} as const satisfies Record<keyof typeof HOUSEHOLD_TABLES, readonly string[]>;

const MEAL_PARENT_COLUMNS = [
	'id',
	'householdId',
	'sourceRecipeId',
	'title',
	'description',
	'imageUrl',
	'date',
	'time',
	'sortOrder',
	'plannedCookUserId',
	'yield',
	'plannedYield',
	'status',
	'prepTimeMinutes',
	'cookTimeMinutes',
	'totalTimeMinutes',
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
	'notes',
	'schemaVersion',
	'revision',
	'createdAt',
	'updatedAt',
	'deletedAt'
] as const;

const CHECK_IN_COLUMNS = [
	'id',
	'reporterUserId',
	'mealId',
	'cookTimeMinutes',
	'verdict',
	'reason',
	'recipeVersionId',
	'schemaVersion',
	'revision',
	'createdAt',
	'updatedAt',
	'deletedAt'
] as const;

const MEAL_SIDE_CARS = [
	['ingredients', 'meal_ingredients', 'mealId'],
	['instructions', 'meal_instructions', 'mealId'],
	['instructionEvents', 'meal_instruction_events', null],
	['applianceRequirements', 'meal_appliance_requirements', 'mealId'],
	['classifications', 'meal_classifications', 'mealId'],
	['media', 'meal_media', 'mealId'],
	['nutritionFacts', 'meal_nutrition_facts', 'mealId']
] as const;

const camelToSnake = (value: string): string =>
	value.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);

const sqlValue = (value: unknown): SqlValue => {
	if (value === undefined) return null;
	if (
		value === null ||
		typeof value === 'string' ||
		typeof value === 'number' ||
		value instanceof ArrayBuffer
	) {
		return value;
	}
	if (typeof value === 'boolean') return value ? 1 : 0;
	throw new TypeError('A normalized D1 column received a non-scalar value.');
};

const pickSnake = (
	source: Record<string, unknown>,
	keys: readonly string[]
): Record<string, SqlValue> =>
	Object.fromEntries(keys.map((key) => [camelToSnake(key), sqlValue(source[key])])) as Record<
		string,
		SqlValue
	>;

const upsert = (
	database: D1Database,
	table: string,
	row: Record<string, SqlValue>,
	conflictColumns: readonly string[] = ['id']
): D1PreparedStatement => {
	const columns = Object.keys(row);
	const updates = columns.filter((column) => !conflictColumns.includes(column));
	const sql = `INSERT INTO ${assertIdentifier(table)} (${columns.map(assertIdentifier).join(', ')})
		VALUES (${columns.map(() => '?').join(', ')})
		ON CONFLICT (${conflictColumns.map(assertIdentifier).join(', ')}) DO UPDATE SET
		${updates.map((column) => `${assertIdentifier(column)} = excluded.${assertIdentifier(column)}`).join(', ')}`;
	return database.prepare(sql).bind(...columns.map((column) => row[column]!));
};

const decodeStoredPayload = (encoded: string): StoredChangePayload => {
	const value: unknown = JSON.parse(encoded);
	if (
		typeof value !== 'object' ||
		value === null ||
		(value as { schemaVersion?: unknown }).schemaVersion !== CURRENT_SCHEMA_VERSION
	) {
		throw new TypeError('Unsupported persisted sync payload.');
	}
	const payload = (value as { payload?: unknown }).payload;
	if (typeof payload !== 'object' || payload === null) {
		throw new TypeError('Malformed persisted sync payload.');
	}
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
		schemaVersion: CURRENT_SCHEMA_VERSION,
		payload: {
			conflictGroups: candidate.conflictGroups,
			aggregate: candidate.aggregate,
			...(candidate.reinstated === true ? { reinstated: true as const } : {})
		}
	};
};

const changeFromRow = (row: ChangeRow): HouseholdSyncChange => {
	const stored = decodeStoredPayload(row.payload);
	return {
		sequence: row.seq,
		mutationId: row.mutation_id,
		originDeviceId: row.origin_device_id,
		actorUserId: row.actor_user_id,
		entityKind: row.entity_kind as HouseholdSyncEntityKind,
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

const isContentGroup = (group: string): boolean =>
	(MEAL_CONTENT_GROUPS as readonly string[]).includes(group);

/**
 * True for a copy mutation, which writes `source` and content groups only (spec §5.3). A mutation
 * that also writes the meal's own groups, such as an archive's Replace, is a full replacement.
 */
const isCopyOnly = (groups: readonly string[]): boolean =>
	groups.includes('source') &&
	groups.every((group) => (MEAL_COPY_GROUPS as readonly string[]).includes(group));

/**
 * True when this upsert turns a recipe-following meal into a meal copy: it carries the `source`
 * group and a copy (spec §5.3).
 */
const copiesMeal = (current: unknown, incoming: unknown, groups: readonly string[]): boolean =>
	current !== null &&
	isLiveMeal(current as StoredMeal) &&
	isRecipeFollowingMeal(current as StoredMeal) &&
	isLiveMeal(incoming as StoredMeal) &&
	!isRecipeFollowingMeal(incoming as StoredMeal) &&
	groups.includes('source');

/**
 * Merges the accepted groups of an incoming meal into the current one. A copy takes every content
 * field from the incoming meal; a meal that stays recipe-following never takes content, and a meal
 * copy never goes back to following.
 */
const mergeMeal = (
	currentInput: unknown | null,
	incomingInput: unknown,
	acceptedGroups: readonly string[],
	revision: number,
	clock: WinningClock
): unknown => {
	const incoming = incomingInput as StoredMeal;
	const current = currentInput as StoredMeal | null;
	if (current === null || !isLiveMeal(current) || !isLiveMeal(incoming)) {
		return { ...incoming, revision, updatedAt: clock.occurredAt };
	}
	const becomesCopy = copiesMeal(current, incoming, acceptedGroups);
	const staysFollowing = isRecipeFollowingMeal(current) && !becomesCopy;
	// A copy reaching a meal copy changes no content: the first copy wins, and the edits that
	// followed each copy are their own mutations (spec §5.3).
	const repeatsCopy = !isRecipeFollowingMeal(current) && isCopyOnly(acceptedGroups);
	const next: Record<string, unknown> = { ...current };
	if (becomesCopy) delete next.followsRecipe;
	const incomingRecord: Record<string, unknown> = { ...incoming };
	const header = [
		'sourceRecipeId',
		'title',
		'description',
		'imageUrl',
		'yield',
		'prepTimeMinutes',
		'cookTimeMinutes',
		'totalTimeMinutes',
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
		'notes'
	];
	const groupFields: Record<string, readonly string[]> = {
		header,
		schedule: ['date', 'time', 'sortOrder', 'plannedCookUserId', 'plannedYield'],
		status: ['status'],
		ingredients: ['ingredients'],
		instructions: ['instructions', 'instructionEvents'],
		appliances: ['applianceRequirements'],
		classifications: ['classifications'],
		media: ['media'],
		nutrition: ['nutritionFacts'],
		deletion: ['deletedAt']
	};
	for (const group of acceptedGroups) {
		if (group === 'source') continue;
		if (
			isContentGroup(group) &&
			(staysFollowing || repeatsCopy || isRecipeFollowingMeal(incoming))
		) {
			continue;
		}
		for (const field of groupFields[group] ?? header) next[field] = incomingRecord[field];
	}
	const clocks = { ...current.conflictClocks };
	for (const group of acceptedGroups) clocks[group] = clock;
	return { ...next, revision, updatedAt: clock.occurredAt, conflictClocks: clocks };
};

/** The fields a recipe-following meal row stores; its content columns are null (spec §5.3). */
const followingMealFromRow = (
	row: Record<string, unknown>,
	conflictClocks: Record<string, unknown>
): unknown => {
	const record = camelize(row);
	return {
		schemaVersion: record.schemaVersion,
		revision: record.revision,
		createdAt: record.createdAt,
		updatedAt: record.updatedAt,
		deletedAt: record.deletedAt,
		conflictClocks,
		id: record.id,
		householdId: record.householdId,
		sourceRecipeId: record.followedRecipeId,
		followsRecipe: true,
		date: record.date,
		time: record.time,
		sortOrder: record.sortOrder,
		plannedCookUserId: record.plannedCookUserId,
		plannedYield: record.plannedYield,
		status: record.status
	};
};

const normalizedStatements = (
	database: D1Database,
	householdId: string,
	entityKind: HouseholdSyncEntityKind,
	aggregate: Record<string, unknown>
): D1PreparedStatement[] => {
	if (entityKind === 'meal') {
		const mealId = String(aggregate.id);
		if ('purgedAt' in aggregate) {
			return [
				database
					.prepare('DELETE FROM meals WHERE id = ? AND household_id = ?')
					.bind(mealId, householdId)
			];
		}
		// A recipe-following row keeps only the meal's own fields and names its recipe in
		// `followed_recipe_id`, which has no foreign key.
		const following = aggregate.followsRecipe === true;
		const statements = [
			upsert(database, 'meals', {
				...pickSnake(aggregate, MEAL_PARENT_COLUMNS),
				...(following ? { title: null, source_recipe_id: null } : {}),
				followed_recipe_id: following ? String(aggregate.sourceRecipeId) : null
			})
		];
		statements.push(
			database
				.prepare(
					'DELETE FROM meal_instruction_events WHERE meal_instruction_id IN (SELECT id FROM meal_instructions WHERE meal_id = ?)'
				)
				.bind(mealId),
			database.prepare('DELETE FROM meal_ingredients WHERE meal_id = ?').bind(mealId),
			database.prepare('DELETE FROM meal_instructions WHERE meal_id = ?').bind(mealId),
			database.prepare('DELETE FROM meal_appliance_requirements WHERE meal_id = ?').bind(mealId),
			database.prepare('DELETE FROM meal_classifications WHERE meal_id = ?').bind(mealId),
			database.prepare('DELETE FROM meal_media WHERE meal_id = ?').bind(mealId),
			database.prepare('DELETE FROM meal_nutrition_facts WHERE meal_id = ?').bind(mealId)
		);
		for (const [property, table, ownerKey] of MEAL_SIDE_CARS) {
			const records = aggregate[property];
			if (!Array.isArray(records)) continue;
			for (const input of records) {
				const source = input as Record<string, unknown>;
				const row = Object.fromEntries(
					Object.entries(source).map(([key, value]) => [camelToSnake(key), sqlValue(value)])
				) as Record<string, SqlValue>;
				if (ownerKey) row[camelToSnake(ownerKey)] = mealId;
				statements.push(upsert(database, table, row));
			}
		}
		return statements;
	}
	if (entityKind === 'meal_check_in') {
		return [
			upsert(database, 'meal_check_ins', {
				...pickSnake(aggregate, CHECK_IN_COLUMNS),
				household_id: householdId
			})
		];
	}
	if (entityKind === 'household') {
		return [
			upsert(database, 'households', pickSnake(aggregate, HOUSEHOLD_TABLE_COLUMNS.household), [
				'household_id'
			])
		];
	}
	const table = HOUSEHOLD_TABLES[entityKind];
	return [upsert(database, table, pickSnake(aggregate, HOUSEHOLD_TABLE_COLUMNS[entityKind]))];
};

const scopeState = async (
	database: D1Database,
	householdId: string
): Promise<HouseholdServerSyncScopeState> => {
	const row = await database
		.prepare(
			`SELECT bootstrap_generation, earliest_retained_sequence, latest_sequence
			 FROM sync_scope_state WHERE audience_kind = 'household' AND audience_id = ?`
		)
		.bind(householdId)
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
	householdId: string,
	entityKind: HouseholdSyncEntityKind,
	entityId: string
): Promise<VersionRow[]> =>
	(
		await database
			.prepare(
				`SELECT conflict_group, revision, last_sequence, winning_occurred_at,
				 winning_origin_device_id, winning_mutation_id, winning_actor_user_id, winning_received_at
				 FROM sync_entity_versions
				 WHERE audience_kind = 'household' AND audience_id = ? AND entity_kind = ? AND entity_id = ?`
			)
			.bind(householdId, entityKind, entityId)
			.all<VersionRow>()
	).results;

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

/** Every household entity kind and the normalized table that holds its current row. */
const ENTITY_TABLES = {
	...HOUSEHOLD_TABLES,
	meal: 'meals',
	meal_check_in: 'meal_check_ins'
} as const satisfies Record<HouseholdSyncEntityKind, string>;

export type HouseholdEntityIdentity = EntityIdentity<HouseholdSyncEntityKind>;

const audience = (householdId: string) => ({ kind: 'household' as const, id: householdId });

/**
 * SQL that is true when the household still holds a readable aggregate for the version row `v`.
 * A normalized row or any retained change makes it readable; `?1` must bind the household ID.
 */
const HELD_ENTITY_SQL = `(
	(v.entity_kind = 'household' AND EXISTS (SELECT 1 FROM households WHERE household_id = ?1))
	OR (v.entity_kind <> 'household' AND (
		EXISTS (SELECT 1 FROM sync_changes c WHERE c.audience_kind = 'household' AND c.audience_id = ?1
			AND c.entity_kind = v.entity_kind AND c.entity_id = v.entity_id)
		OR CASE v.entity_kind ${Object.entries(ENTITY_TABLES)
			.filter(([kind]) => kind !== 'household')
			.map(
				([kind, table]) =>
					`WHEN ${kindLiteral(kind)} THEN EXISTS (SELECT 1 FROM ${assertIdentifier(table)} r
						WHERE r.id = v.entity_id AND r.household_id = ?1)`
			)
			.join(' ')} ELSE 0 END
	))
)`;

/**
 * Reads the current snapshot change for each held identity in a fixed number of statements:
 * versions, one row query per kind, the meal sidecars, and fallbacks for rows that are gone.
 * Identities the household does not hold are left out. Results keep the input order.
 */
const readSnapshotChanges = async (
	database: D1Database,
	householdId: string,
	identities: readonly HouseholdEntityIdentity[]
): Promise<HouseholdSyncChange[]> => {
	if (identities.length === 0) return [];
	const idsByKind = groupBy(identities, ({ entityKind }) => entityKind);
	const mealIds = idsByKind.get('meal')?.map(({ entityId }) => entityId) ?? [];
	const [versionRows, rowGroups, sidecars, household] = await Promise.all([
		queryAll<VersionRow & { entity_kind: string; entity_id: string }>(
			database,
			`SELECT entity_kind, entity_id, conflict_group, revision, last_sequence, winning_occurred_at,
			 winning_origin_device_id, winning_mutation_id, winning_actor_user_id, winning_received_at
			 FROM sync_entity_versions
			 WHERE audience_kind = 'household' AND audience_id = ?
			 AND (entity_kind, entity_id) IN (${JSON_IDENTITIES})`,
			householdId,
			identitiesJson(identities)
		),
		Promise.all(
			[...idsByKind.entries()].map(async ([kind, group]) => {
				const table = assertIdentifier(ENTITY_TABLES[kind as HouseholdSyncEntityKind]);
				const rows =
					kind === 'household'
						? await queryAll(database, `SELECT * FROM ${table} WHERE household_id = ?`, householdId)
						: await queryAll(
								database,
								`SELECT * FROM ${table} WHERE household_id = ? AND id IN (${JSON_IDS})`,
								householdId,
								JSON.stringify(group.map(({ entityId }) => entityId))
							);
				return rows.map((row) => ({
					key: householdSyncEntityKey(
						kind as HouseholdSyncEntityKind,
						String(kind === 'household' ? row.household_id : row.id)
					),
					row
				}));
			})
		),
		mealIds.length > 0 ? readSidecars(database, 'meal', mealIds) : new Map(),
		database
			.prepare('SELECT created_by_user_id FROM households WHERE household_id = ?')
			.bind(householdId)
			.first<{ created_by_user_id: string | null }>()
	]);
	const versionsByKey = groupBy(versionRows, (row) =>
		householdSyncEntityKey(row.entity_kind as HouseholdSyncEntityKind, row.entity_id)
	);
	const rowsByKey = new Map(rowGroups.flat().map(({ key, row }) => [key, row]));
	const missing = identities.filter(
		(identity) =>
			identity.entityKind !== 'household' &&
			!rowsByKey.has(householdSyncEntityKey(identity.entityKind, identity.entityId))
	);
	const latestPayloads = new Map(
		missing.length === 0
			? []
			: (
					await queryAll<{
						entity_kind: HouseholdSyncEntityKind;
						entity_id: string;
						payload: string;
					}>(
						database,
						`SELECT entity_kind, entity_id, payload, MAX(seq) AS seq FROM sync_changes
						 WHERE audience_kind = 'household' AND audience_id = ?
						 AND (entity_kind, entity_id) IN (${JSON_IDENTITIES})
						 GROUP BY entity_kind, entity_id`,
						householdId,
						identitiesJson(missing)
					)
				).map((row) => [
					householdSyncEntityKey(row.entity_kind, row.entity_id),
					decodeStoredPayload(row.payload).payload.aggregate
				])
	);

	const changes: HouseholdSyncChange[] = [];
	for (const { entityKind, entityId } of identities) {
		const key = householdSyncEntityKey(entityKind, entityId);
		const versions = versionsByKey.get(key);
		if (!versions) continue;
		const row = rowsByKey.get(key);
		const clocks = conflictClocks(versions);
		let aggregate: unknown;
		if (!row) {
			if (!latestPayloads.has(key)) continue;
			aggregate = latestPayloads.get(key);
		} else if (entityKind === 'household') {
			aggregate = {
				...camelize(row),
				deletionState: 'active',
				localOnly: false,
				conflictClocks: clocks
			};
		} else if (entityKind === 'meal_check_in') {
			aggregate = { ...camelize(row, ['household_id']), conflictClocks: clocks };
		} else if (entityKind === 'meal') {
			aggregate =
				row.followed_recipe_id !== null
					? followingMealFromRow(row, clocks)
					: {
							...camelize(row, ['followed_recipe_id']),
							conflictClocks: clocks,
							...sidecars.get(entityId)
						};
		} else {
			const record = isCatalogEntityKind(entityKind) ? catalogRowFromD1(row) : camelize(row);
			if (entityKind === 'householdAppliance') record.available = record.available === 1;
			aggregate = { ...record, conflictClocks: clocks };
		}
		changes.push(
			syntheticChange(
				householdId,
				entityKind,
				entityId,
				aggregate,
				versions,
				household?.created_by_user_id ?? null
			)
		);
	}
	return changes;
};

const syntheticChange = (
	householdId: string,
	entityKind: HouseholdSyncEntityKind,
	entityId: string,
	aggregate: unknown,
	versions: readonly VersionRow[],
	householdCreatorId: string | null
): HouseholdSyncChange => {
	const winner = versions.toSorted((left, right) => right.last_sequence - left.last_sequence)[0]!;
	const record = aggregate as { deletedAt?: string | null; purgedAt?: string };
	let actorUserId = winner.winning_actor_user_id;
	if (!actorUserId && entityKind === 'meal_check_in') {
		const reporterUserId = (aggregate as { reporterUserId?: unknown }).reporterUserId;
		if (typeof reporterUserId === 'string' && reporterUserId.length > 0)
			actorUserId = reporterUserId;
	}
	actorUserId ??= householdCreatorId ?? `household:${householdId}`;
	return {
		sequence: winner.last_sequence,
		mutationId: winner.winning_mutation_id,
		originDeviceId: winner.winning_origin_device_id,
		actorUserId,
		entityKind,
		entityId,
		conflictGroups: versions.map(({ conflict_group }) => conflict_group) as [string, ...string[]],
		operation: record.deletedAt || record.purgedAt ? 'delete' : 'upsert',
		resultingRevision: Math.max(...versions.map(({ revision }) => revision)),
		occurredAt: winner.winning_occurred_at as `${string}Z`,
		receivedAt: (winner.winning_received_at ?? winner.winning_occurred_at) as `${string}Z`,
		aggregate,
		tombstoneExpiresAt: null
	};
};

const ENTITY_HEAD_SQL = entityHeadSql('household');

/** The household's latest sequence bound to `?`; every household change moves it. */
const HOUSEHOLD_HEAD_SQL = `(SELECT COALESCE(MAX(latest_sequence), 0) FROM sync_scope_state
	WHERE audience_kind = 'household' AND audience_id = ?)`;

/**
 * The statements that record one household change: the change, its group versions, and the
 * household's latest sequence. With a `condition`, the change holds its payload only while the
 * condition is true; otherwise the NULL payload fails NOT NULL and rolls the whole batch back.
 */
const changeStatements = (
	database: D1Database,
	change: {
		readonly householdId: string;
		readonly entityKind: HouseholdSyncEntityKind;
		readonly entityId: string;
		readonly groups: readonly string[];
		readonly operation: 'upsert' | 'delete';
		readonly revision: number;
		readonly actorUserId: string;
		readonly clock: WinningClock;
		readonly receivedAt: string;
		readonly payload: string;
		readonly tombstoneExpiresAt: string | null;
		readonly condition?: { readonly sql: string; readonly binds: readonly SqlValue[] };
	}
): D1PreparedStatement[] => {
	const { householdId, entityKind, entityId, clock } = change;
	return [
		database
			.prepare(
				`INSERT INTO sync_changes
				 (mutation_id, actor_user_id, origin_device_id, audience_kind, audience_id, entity_kind,
				  entity_id, conflict_group, operation, resulting_revision, occurred_at, received_at,
				  payload, tombstone_expires_at)
				 VALUES (?, ?, ?, 'household', ?, ?, ?, ?, ?, ?, ?, ?,
				  ${change.condition ? `CASE WHEN ${change.condition.sql} THEN ? END` : '?'}, ?)`
			)
			.bind(
				clock.mutationId,
				change.actorUserId,
				clock.originDeviceId,
				householdId,
				entityKind,
				entityId,
				change.groups.join(','),
				change.operation,
				change.revision,
				clock.occurredAt,
				change.receivedAt,
				...(change.condition?.binds ?? []),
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
					 VALUES ('household', ?, ?, ?, ?, ?,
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
					householdId,
					entityKind,
					entityId,
					group,
					change.revision,
					clock.mutationId,
					clock.occurredAt,
					clock.originDeviceId,
					clock.mutationId,
					change.actorUserId,
					change.receivedAt
				)
		),
		database
			.prepare(
				`INSERT INTO sync_scope_state
				 (audience_kind, audience_id, bootstrap_generation, earliest_retained_sequence,
				  latest_sequence, updated_at)
				 VALUES ('household', ?, 1, 0, (SELECT seq FROM sync_changes WHERE mutation_id = ?), ?)
				 ON CONFLICT(audience_kind, audience_id) DO UPDATE SET
				  latest_sequence = excluded.latest_sequence, updated_at = excluded.updated_at`
			)
			.bind(householdId, clock.mutationId, change.receivedAt)
	];
};

/** What a revocation commits with when members leave a household (spec §4.3). */
export interface DepartureCopies {
	/** The statements that turn the leavers' followed meals into meal copies, as household changes. */
	readonly statements: readonly D1PreparedStatement[];
	/** The household's head when its meals were read. The revocation commits only while it holds. */
	readonly guard: CommitGuard;
}

/**
 * Turns the household's live recipe-following meals of the leavers' recipes into meal copies of
 * the versions they show (spec §4.3), so the household follows only its current members' recipes.
 * Each copy is a household change from the leaver, and reaches the remaining members through
 * household sync. Everything is read at the household's head, which a meal, check-in, timezone, or
 * shared-version write moves; the revocation commits these statements in its own batch, under the
 * returned guard, and reads again when another household write lands first.
 */
export const departureCopies = async (
	database: D1Database,
	input: {
		readonly householdId: string;
		readonly leaverUserIds: readonly string[];
		readonly receivedAt: string;
	}
): Promise<DepartureCopies> => {
	const { householdId, receivedAt } = input;
	const guard = await readCommitGuard(database, HOUSEHOLD_HEAD_SQL, householdId);
	if (input.leaverUserIds.length === 0) return { statements: [], guard };
	const followed = await queryAll<{ id: string; owner_user_id: string }>(
		database,
		`SELECT m.id, v.owner_user_id FROM meals m
		 JOIN (SELECT DISTINCT recipe_id, owner_user_id FROM recipe_versions
		  WHERE owner_user_id IN (${JSON_IDS})) v ON v.recipe_id = m.followed_recipe_id
		 WHERE m.household_id = ? AND m.deleted_at IS NULL`,
		JSON.stringify(input.leaverUserIds),
		householdId
	);
	if (followed.length === 0) return { statements: [], guard };
	const owners = new Map(followed.map(({ id, owner_user_id }) => [id, owner_user_id]));
	const meals = (
		await readSnapshotChanges(
			database,
			householdId,
			followed.map(({ id }) => ({ entityKind: 'meal' as const, entityId: id }))
		)
	)
		.map(({ aggregate }) => aggregate as StoredMeal)
		.filter(isLiveMeal)
		.filter(isRecipeFollowingMeal);
	const [contextOf, liveRecipes] = await Promise.all([
		loadMealResolution(database, householdId, meals),
		queryAll<{ id: string }>(
			database,
			`SELECT id FROM recipes WHERE id IN (${JSON_IDS})`,
			JSON.stringify([...new Set(meals.map(({ sourceRecipeId }) => sourceRecipeId))])
		).then((rows) => new Set(rows.map(({ id }) => id)))
	]);
	const originDeviceId = uuidv7();
	const statements = meals.flatMap((meal) => {
		const copy = resolveMeal(meal, contextOf(meal));
		// D1 holds a version of every recipe a meal follows (spec §8.7), so this is not reached.
		if (copy === null) return [];
		const clock = { occurredAt: receivedAt, originDeviceId, mutationId: uuidv7() };
		const revision = meal.revision + 1;
		const merged = mergeMeal(meal, copy, MEAL_COPY_GROUPS, revision, clock);
		// A purged recipe leaves no row for the copy's provenance to name (spec §5.3).
		const aggregate = decodeHouseholdSyncAggregate(
			'meal',
			meal.id,
			householdId,
			liveRecipes.has(meal.sourceRecipeId)
				? merged
				: { ...(merged as object), sourceRecipeId: null }
		).aggregate;
		return [
			...normalizedStatements(database, householdId, 'meal', aggregate),
			...changeStatements(database, {
				householdId,
				entityKind: 'meal',
				entityId: meal.id,
				groups: MEAL_COPY_GROUPS,
				operation: 'upsert',
				revision,
				actorUserId: owners.get(meal.id)!,
				clock,
				receivedAt,
				payload: JSON.stringify({
					schemaVersion: CURRENT_SCHEMA_VERSION,
					payload: { conflictGroups: MEAL_COPY_GROUPS, aggregate }
				}),
				tombstoneExpiresAt: null
			})
		];
	});
	return { statements, guard };
};

type HouseholdCommitInput = Parameters<HouseholdSyncRepository['commit']>[0];

export class D1HouseholdSyncRepository implements HouseholdSyncRepository {
	constructor(private readonly database: D1Database) {}

	readScopeState(householdId: string) {
		return scopeState(this.database, householdId);
	}

	/** Reads the held aggregates for these identities, in input order, at a fixed statement cost. */
	readEntities(householdId: string, identities: readonly HouseholdEntityIdentity[]) {
		return readSnapshotChanges(this.database, householdId, identities);
	}

	/** Reads every held aggregate of these kinds, in entity-key order. */
	async readEntitiesOfKinds(householdId: string, kinds: readonly HouseholdSyncEntityKind[]) {
		const identities = await listHeldIdentities(
			this.database,
			audience(householdId),
			HELD_ENTITY_SQL,
			{ kinds }
		);
		return readSnapshotChanges(this.database, householdId, identities);
	}

	async pull(householdId: string, after: number, limit: number): Promise<HouseholdServerSyncPage> {
		const rows = (
			await this.database
				.prepare(
					`SELECT * FROM sync_changes
					 WHERE audience_kind = 'household' AND audience_id = ? AND seq > ?
					 ORDER BY seq LIMIT ?`
				)
				.bind(householdId, after, limit + 1)
				.all<ChangeRow>()
		).results;
		// Read the floor after the rows, so it covers any change the nightly cleanup removed meanwhile.
		const state = await scopeState(this.database, householdId);
		const hasMore = rows.length > limit;
		const selected = rows.slice(0, limit);
		return {
			...state,
			changes: selected.map(changeFromRow),
			throughSequence: selected.at(-1)?.seq ?? Math.min(after, state.latestSequence),
			hasMore
		};
	}

	async bootstrap(
		householdId: string,
		page: HouseholdServerBootstrapPageRequest
	): Promise<HouseholdServerBootstrapPage> {
		// Read the watermark before the listing: a commit landing between them then
		// appears on the page instead of being skipped above throughSequence.
		const state = await scopeState(this.database, householdId);
		const identities = await listHeldIdentities<HouseholdSyncEntityKind>(
			this.database,
			audience(householdId),
			HELD_ENTITY_SQL,
			{ afterEntityKey: page.afterEntityKey, limit: page.limit + 1 }
		);
		const authoritativeIds = await heldManifestKeys(
			this.database,
			audience(householdId),
			HELD_ENTITY_SQL,
			page.manifest
		);
		const selected = identities.slice(0, page.limit);
		const last = selected.at(-1);
		const aggregates = await markReinstated(
			this.database,
			audience(householdId),
			await readSnapshotChanges(this.database, householdId, selected)
		);
		// Each page carries the versions its recipe-following meals resolve among, as long as the
		// household still receives them (spec §8.7).
		const followedRecipeIds = aggregates.flatMap(({ entityKind, aggregate }) =>
			entityKind === 'meal' &&
			isLiveMeal(aggregate as StoredMeal) &&
			isRecipeFollowingMeal(aggregate as StoredMeal)
				? [(aggregate as { sourceRecipeId: string }).sourceRecipeId]
				: []
		);
		const sharedVersions = (
			await readHouseholdRecipeVersions(this.database, householdId, followedRecipeIds)
		).map((version) => sharedVersionSnapshot(version, state.latestSequence));
		// The first page brings the foods and units its members have in review (spec §5.5).
		const sharedCatalog =
			page.afterEntityKey === null
				? (await readHouseholdCatalog(this.database, householdId, page.readerUserId)).map(
						(entity) =>
							sharedSnapshot(entity, {
								sequence: state.latestSequence,
								actorUserId: entity.aggregate.submittedByUserId ?? householdId,
								at: entity.aggregate.updatedAt
							})
					)
				: [];
		return {
			...state,
			aggregates: [...sharedCatalog, ...sharedVersions, ...aggregates],
			authoritativeIds,
			nextEntityKey:
				identities.length > page.limit && last
					? householdSyncEntityKey(last.entityKind, last.entityId)
					: null,
			...(page.afterEntityKey === null
				? { memberUserIds: await activeMemberIds(this.database, householdId) }
				: {})
		};
	}

	private async reject(input: {
		householdId: string;
		mutation: HouseholdSyncMutation;
		receivedAt: string;
		code: string;
	}): Promise<MutationReceipt> {
		const retainUntil = new Date(Date.parse(input.receivedAt) + 365 * 86_400_000).toISOString();
		await this.database
			.prepare(
				`INSERT INTO sync_mutation_receipts
				 (mutation_id, audience_kind, audience_id, entity_kind, entity_id, status, sequence,
				  resulting_revision, error_code, created_at, retain_until)
				 VALUES (?, 'household', ?, ?, ?, 'rejected', NULL, NULL, ?, ?, ?)`
			)
			.bind(
				input.mutation.mutationId,
				input.householdId,
				input.mutation.entityKind,
				input.mutation.entityId,
				input.code,
				input.receivedAt,
				retainUntil
			)
			.run();
		return {
			mutationId: input.mutation.mutationId,
			status: 'rejected',
			sequence: null,
			resultingRevision: null,
			errorCode: input.code
		};
	}

	async commit(input: HouseholdCommitInput): Promise<MutationReceipt> {
		return (await this.commitWithResult(input)).receipt;
	}

	/**
	 * Commits one mutation and returns the aggregate it stored. The merge base is read before the
	 * write batch, so the batch only applies while the entity head is unchanged; a concurrent
	 * commit makes it retry against the new head instead of overwriting the other edit.
	 */
	async commitWithResult(input: HouseholdCommitInput): Promise<CommitResult> {
		for (let attempt = 1; attempt <= MAX_COMMIT_ATTEMPTS; attempt += 1) {
			const result = await this.attemptCommit(input);
			if (result !== COMMIT_RACED) return result;
		}
		throw new ServerSyncUnavailable({
			code: 'commit_contention',
			message: 'The entity kept changing while this mutation was committed.'
		});
	}

	private async attemptCommit(
		input: HouseholdCommitInput
	): Promise<CommitResult | typeof COMMIT_RACED> {
		const existingReceipt = await this.database
			.prepare('SELECT * FROM sync_mutation_receipts WHERE mutation_id = ?')
			.bind(input.mutation.mutationId)
			.first<ReceiptRow>();
		if (existingReceipt) {
			const receipt = receiptFromRow(existingReceipt, true);
			// A batch that committed but threw retries here; the write did land, so
			// return the stored aggregate instead of null.
			const aggregate =
				receipt.status === 'accepted' || receipt.status === 'duplicate'
					? ((
							await readSnapshotChanges(this.database, input.householdId, [
								{
									entityKind: input.mutation.entityKind,
									entityId: input.mutation.entityId
								}
							])
						)[0]?.aggregate ?? null)
					: null;
			return { receipt, aggregate };
		}
		const rejected = async (code: string) => ({
			receipt: await this.reject({ ...input, code }),
			aggregate: null
		});

		const decodedIncoming = decodeHouseholdSyncAggregate(
			input.mutation.entityKind,
			input.mutation.entityId,
			input.householdId,
			input.mutation.aggregate
		);
		if (input.mutation.entityKind === 'meal_check_in') {
			const mealId = decodedIncoming.aggregate.mealId;
			if (typeof mealId === 'string') {
				const ownedMeal = await this.database
					.prepare('SELECT 1 AS present FROM meals WHERE id = ? AND household_id = ?')
					.bind(mealId, input.householdId)
					.first<{ present: number }>();
				if (!ownedMeal) return rejected('meal_household_mismatch');
			}
		}
		if (
			input.mutation.entityKind === 'meal' &&
			input.mutation.conflictGroups.includes('schedule')
		) {
			const plannedCookUserId = decodedIncoming.aggregate.plannedCookUserId;
			if (typeof plannedCookUserId === 'string') {
				const currentMember = await this.database
					.prepare(
						`SELECT 1 AS present FROM household_memberships
						 WHERE household_id = ? AND workos_user_id = ? AND status = 'active'`
					)
					.bind(input.householdId, plannedCookUserId)
					.first<{ present: number }>();
				if (!currentMember) return rejected('planned_cook_not_member');
			}
		}
		if (isCatalogEntityKind(input.mutation.entityKind)) {
			const refusal = await refuseCatalogWrite(
				this.database,
				input.mutation.entityKind,
				{ scopeKind: 'household', scopeId: input.householdId },
				decodedIncoming.aggregate as unknown as CatalogRow
			);
			if (refusal !== null) return rejected(refusal);
		}
		if (input.mutation.entityKind === 'meal') {
			const incoming = decodedIncoming.aggregate as unknown as StoredMeal;
			if (isMealAggregate(incoming)) await requireCatalogRows(this.database, incoming.ingredients);
		}
		// Read the head before the tombstone: a deletion committing in between moves the head, so the
		// guarded batch retries and the revival decision sees it.
		const versions = await readVersions(
			this.database,
			input.householdId,
			input.mutation.entityKind,
			input.mutation.entityId
		);
		const activeTombstone = await this.database
			.prepare(
				`SELECT 1 AS present FROM sync_tombstones
				 WHERE audience_kind = 'household' AND audience_id = ? AND entity_kind = ? AND entity_id = ?
				 AND expires_at > ?`
			)
			.bind(input.householdId, input.mutation.entityKind, input.mutation.entityId, input.receivedAt)
			.first<{ present: number }>();
		const stalenessThresholdMinutes =
			(
				await this.database
					.prepare('SELECT staleness_threshold_minutes FROM households WHERE household_id = ?')
					.bind(input.householdId)
					.first<{ staleness_threshold_minutes: number }>()
			)?.staleness_threshold_minutes ?? DEFAULT_STALENESS_THRESHOLD_MINUTES;
		const reinstated = activeTombstone !== null && input.mutation.operation === 'upsert';
		if (
			reinstated &&
			(decodedIncoming.aggregate.deletedAt !== null ||
				!isRecentEdit(input.mutation.occurredAt, input.receivedAt, stalenessThresholdMinutes))
		) {
			return rejected('tombstoned_entity');
		}

		const versionByGroup = new Map(versions.map((version) => [version.conflict_group, version]));
		const winningGroups =
			input.mode === 'live'
				? [...input.mutation.conflictGroups]
				: input.mutation.conflictGroups.filter((group) => {
						const version = versionByGroup.get(group);
						return incomingWinsHistoricalConflict(
							version
								? {
										occurredAt: version.winning_occurred_at,
										originDeviceId: version.winning_origin_device_id,
										mutationId: version.winning_mutation_id
									}
								: null,
							input.mutation,
							stalenessThresholdMinutes
						);
					});
		if (winningGroups.length === 0) {
			return rejected('historical_loser');
		}

		const head = Math.max(0, ...versions.map(({ last_sequence }) => last_sequence));
		const [currentChange] = await readSnapshotChanges(this.database, input.householdId, [
			{ entityKind: input.mutation.entityKind, entityId: input.mutation.entityId }
		]);
		const current = currentChange?.aggregate ?? null;
		const isMeal = input.mutation.entityKind === 'meal';
		const incomingMeal = decodedIncoming.aggregate as StoredMeal;
		// A copy writes every content group, whichever of them a later local edit now owns.
		const acceptedGroups =
			isMeal && copiesMeal(current, incomingMeal, winningGroups)
				? [...new Set([...winningGroups, ...MEAL_COPY_GROUPS])]
				: winningGroups;
		const revision = Math.max(0, ...versions.map(({ revision }) => revision)) + 1;
		const clock = {
			occurredAt: input.mutation.occurredAt,
			originDeviceId: input.mutation.originDeviceId,
			mutationId: input.mutation.mutationId
		};
		const tombstoneExpiresAt =
			input.mutation.operation === 'delete'
				? new Date(Date.parse(input.receivedAt) + 365 * 86_400_000).toISOString()
				: null;
		const result =
			input.mutation.operation === 'delete' && input.mutation.entityKind === 'meal'
				? {
						schemaVersion: CURRENT_SCHEMA_VERSION,
						revision,
						createdAt: decodedIncoming.aggregate.createdAt,
						updatedAt: input.mutation.occurredAt,
						deletedAt: input.mutation.occurredAt,
						conflictClocks: { deletion: clock },
						id: input.mutation.entityId,
						householdId: input.householdId,
						purgedAt: input.receivedAt,
						retainUntil: tombstoneExpiresAt!
					}
				: input.mutation.entityKind === 'meal'
					? mergeMeal(current, decodedIncoming.aggregate, acceptedGroups, revision, clock)
					: {
							...decodedIncoming.aggregate,
							// A device can still name a creator whose account has been deleted since.
							...(input.mutation.entityKind === 'household' && current
								? { createdByUserId: (current as Household).createdByUserId }
								: {}),
							revision,
							updatedAt: input.mutation.occurredAt,
							conflictClocks: {
								...((current as { conflictClocks?: Record<string, unknown> } | null)
									?.conflictClocks ?? {}),
								...Object.fromEntries(acceptedGroups.map((group) => [group, clock]))
							}
						};
		const follows =
			isMeal && isLiveMeal(result as StoredMeal) && isRecipeFollowingMeal(result as StoredMeal);
		// Purging a source recipe nulls meal-copy provenance (§5.3). An offline or revived meal copy
		// written after that still names the recipe, so it gets the same null instead of failing the
		// foreign key. A recipe-following meal names its recipe in `followed_recipe_id` instead.
		const sourceRecipeId = (result as { sourceRecipeId?: unknown }).sourceRecipeId;
		const sourceRecipePurged =
			!follows &&
			typeof sourceRecipeId === 'string' &&
			(await this.database
				.prepare('SELECT 1 AS present FROM recipes WHERE id = ?')
				.bind(sourceRecipeId)
				.first()) === null;
		// A meal that starts following a recipe shares it, so it is checked before anything is
		// stored (§8.7). One that already follows it in D1 keeps syncing, even once it is purged.
		const followedRecipeId = follows ? (result as RecipeFollowingMeal).sourceRecipeId : null;
		const alreadyFollows =
			current !== null &&
			isLiveMeal(current as StoredMeal) &&
			isRecipeFollowingMeal(current as StoredMeal) &&
			(current as RecipeFollowingMeal).sourceRecipeId === followedRecipeId;
		const following =
			followedRecipeId !== null && !alreadyFollows
				? await this.startFollowing(input, followedRecipeId)
				: { versions: [], guards: [] };
		if ('refusal' in following) return rejected(following.refusal);
		const { versions: sharedVersions, guards } = following;
		const guardSql = commitGuardSql(guards);
		const decodedResult = decodeHouseholdSyncAggregate(
			input.mutation.entityKind,
			input.mutation.entityId,
			input.householdId,
			sourceRecipePurged ? { ...(result as object), sourceRecipeId: null } : result
		);
		const payload = JSON.stringify({
			schemaVersion: CURRENT_SCHEMA_VERSION,
			payload: {
				conflictGroups: acceptedGroups,
				aggregate: decodedResult.aggregate,
				...(reinstated ? { reinstated: true } : {})
			}
		});
		const receiptRetainUntil = new Date(
			Date.parse(input.receivedAt) + 365 * 86_400_000
		).toISOString();
		const statements = [
			this.database
				.prepare(
					`INSERT INTO users (workos_user_id, schema_version, revision, created_at, updated_at)
					 VALUES (?, 1, 1, ?, ?) ON CONFLICT(workos_user_id) DO NOTHING`
				)
				.bind(input.actorUserId, input.receivedAt, input.receivedAt),
			...(isMeal
				? shareMealPictureStatements(this.database, {
						householdId: input.householdId,
						actorUserId: input.actorUserId,
						imageUrl: decodedResult.aggregate.imageUrl
					})
				: []),
			...normalizedStatements(
				this.database,
				input.householdId,
				input.mutation.entityKind,
				decodedResult.aggregate
			),
			// A moved head leaves the payload NULL, which fails NOT NULL and rolls the batch back.
			...changeStatements(this.database, {
				householdId: input.householdId,
				entityKind: input.mutation.entityKind,
				entityId: input.mutation.entityId,
				groups: acceptedGroups,
				operation: input.mutation.operation,
				revision,
				actorUserId: input.actorUserId,
				clock,
				receivedAt: input.receivedAt,
				payload,
				tombstoneExpiresAt,
				condition: {
					sql: `${ENTITY_HEAD_SQL} = ?${guardSql.sql}`,
					binds: [
						input.householdId,
						input.mutation.entityKind,
						input.mutation.entityId,
						head,
						...guardSql.binds
					]
				}
			})
		];
		statements.push(
			this.database
				.prepare(
					`INSERT INTO sync_devices
					 (device_id, workos_user_id, created_at, last_seen_at, last_app_version, last_protocol_version)
					 VALUES (?, ?, ?, ?, 'v1', 1)
					 ON CONFLICT(device_id, workos_user_id) DO UPDATE SET last_seen_at = excluded.last_seen_at,
					  last_app_version = excluded.last_app_version,
					  last_protocol_version = excluded.last_protocol_version`
				)
				.bind(input.deviceId, input.actorUserId, input.receivedAt, input.receivedAt),
			this.database
				.prepare(
					`INSERT INTO sync_mutation_receipts
					 (mutation_id, audience_kind, audience_id, entity_kind, entity_id, status, sequence,
					  resulting_revision, error_code, created_at, retain_until)
					 VALUES (?, 'household', ?, ?, ?, 'accepted',
					  (SELECT seq FROM sync_changes WHERE mutation_id = ?), ?, NULL, ?, ?)`
				)
				.bind(
					input.mutation.mutationId,
					input.householdId,
					input.mutation.entityKind,
					input.mutation.entityId,
					input.mutation.mutationId,
					revision,
					input.receivedAt,
					receiptRetainUntil
				)
		);
		if (tombstoneExpiresAt) {
			statements.push(
				this.database
					.prepare(
						`INSERT INTO sync_tombstones
						 (audience_kind, audience_id, entity_kind, entity_id, deletion_sequence, deleted_at,
						  expires_at, previous_server_ack)
						 VALUES ('household', ?, ?, ?, (SELECT seq FROM sync_changes WHERE mutation_id = ?), ?, ?, 1)
						 ON CONFLICT(audience_kind, audience_id, entity_kind, entity_id) DO UPDATE SET
						  deletion_sequence = excluded.deletion_sequence, deleted_at = excluded.deleted_at,
						  expires_at = excluded.expires_at, previous_server_ack = 1`
					)
					.bind(
						input.householdId,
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
						`DELETE FROM sync_tombstones WHERE audience_kind = 'household' AND audience_id = ?
						 AND entity_kind = ? AND entity_id = ?`
					)
					.bind(input.householdId, input.mutation.entityKind, input.mutation.entityId)
			);
		}
		if (sharedVersions.length > 0) {
			statements.push(
				...sharedVersionStatements(this.database, {
					versions: sharedVersions,
					householdIds: [input.householdId],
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
			if (await this.raced(input, head, guards)) return COMMIT_RACED;
			throw error;
		}
		const receipt = await this.database
			.prepare('SELECT * FROM sync_mutation_receipts WHERE mutation_id = ?')
			.bind(input.mutation.mutationId)
			.first<ReceiptRow>();
		if (!receipt) throw new TypeError('The committed mutation has no receipt.');
		return { receipt: receiptFromRow(receipt), aggregate: decodedResult.aggregate };
	}

	/** True when another commit moved the entity head or a guard, or stored this mutation first. */
	private async raced(
		input: HouseholdCommitInput,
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
				input.householdId,
				input.mutation.entityKind,
				input.mutation.entityId,
				input.mutation.mutationId,
				...guardSql.binds
			)
			.first<{ head: number; stored: number; guarded: number }>();
		return row !== null && (row.head !== head || row.stored === 1 || row.guarded === 0);
	}

	/** True when a live recipe-following meal in the household follows the recipe. */
	private async householdFollows(householdId: string, recipeId: string): Promise<boolean> {
		const row = await this.database
			.prepare(
				`SELECT 1 AS present FROM meals WHERE household_id = ? AND followed_recipe_id = ?
				 AND deleted_at IS NULL LIMIT 1`
			)
			.bind(householdId, recipeId)
			.first();
		return row !== null;
	}

	/**
	 * Checks a meal that starts following `recipeId` in the household (spec §8.7) and returns the
	 * versions to share with it. A household follows only its current members' recipes, so the
	 * meal commits only while the recipe's owner is an active member. Only the owner may follow it
	 * first, which shares every version under a guard that no version was written since they were
	 * read; anyone may follow a recipe the household already receives. A purged recipe is refused,
	 * and one whose versions D1 does not hold yet makes the device retry. A refusal carries no
	 * recipe content.
	 */
	private async startFollowing(
		input: HouseholdCommitInput,
		recipeId: string
	): Promise<
		| { readonly refusal: string }
		| { readonly versions: readonly RecipeVersion[]; readonly guards: readonly CommitGuard[] }
	> {
		const guard = await readCommitGuard(this.database, VERSION_HEAD_SQL, recipeId);
		const [recipe, purged, versions] = await Promise.all([
			this.database
				.prepare('SELECT owner_user_id FROM recipes WHERE id = ?')
				.bind(recipeId)
				.first<{ owner_user_id: string }>(),
			this.database
				.prepare(
					`SELECT 1 AS present FROM sync_tombstones
					 WHERE audience_kind = 'user' AND entity_kind = 'recipe' AND entity_id = ?`
				)
				.bind(recipeId)
				.first(),
			readRecipeVersions(this.database, [recipeId])
		]);
		if (recipe === null && purged !== null) return { refusal: 'tombstoned_entity' };
		const owner = recipe?.owner_user_id ?? versions[0]?.ownerUserId;
		if (owner === undefined || versions.length === 0) {
			if (owner !== undefined && owner !== input.actorUserId) return { refusal: RECIPE_NOT_SHARED };
			throw new ServerSyncUnavailable({
				code: 'source_recipe_pending',
				message: 'The recipe this meal follows has no version in D1 yet.'
			});
		}
		const member = await readCommitGuard(
			this.database,
			ACTIVE_MEMBER_SQL,
			owner,
			input.householdId
		);
		if (member.value === 0) return { refusal: RECIPE_NOT_SHARED };
		const follows = await this.householdFollows(input.householdId, recipeId);
		if (owner !== input.actorUserId && !follows) return { refusal: RECIPE_NOT_SHARED };
		return follows ? { versions: [], guards: [member] } : { versions, guards: [guard, member] };
	}

	async prune(input: { now: string; changeCutoff: string }): Promise<void> {
		await pruneSyncRetentionBatch(this.database, {
			audienceKind: 'household',
			...input
		});
	}
}
