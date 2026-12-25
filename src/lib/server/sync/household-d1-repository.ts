import { Option, Schema } from 'effect';
import { uuidv7 } from 'uuidv7';

import { CURRENT_SCHEMA_VERSION } from '$lib/domain/contracts/versions.js';
import type { Household } from '$lib/domain/household/contracts.js';
import {
	DEFAULT_STALENESS_THRESHOLD_MINUTES,
	isRecentEdit
} from '$lib/domain/household/staleness.js';
import {
	copyRecipeIntoMeal,
	mealWithoutRecipe,
	resolveMealVersion
} from '$lib/domain/meals/recipe-following.js';
import {
	MEAL_CONTENT_GROUPS,
	MEAL_COPY_GROUPS,
	isLiveMeal,
	isMealAggregate,
	isRecipeFollowingMeal,
	type MealCheckIn,
	type RecipeFollowingMeal,
	type StoredMeal
} from '$lib/domain/meals/schema.js';
import { RecipeAggregateSchema, type RecipeAggregate } from '$lib/domain/recipes/schema.js';
import {
	isContentVersion,
	newestContentVersion,
	type RecipeVersion
} from '$lib/domain/recipes/versions.js';
import { isCatalogEntityKind, type CatalogRow } from '$lib/domain/taxonomy/schema.js';
import {
	CATALOG_ROW_NOT_EDITABLE,
	PART_ID_REPEATED,
	RECORD_NOT_OWNED,
	type MutationReceipt
} from '$lib/sync/contracts.js';
import {
	RECIPE_NOT_SHARED,
	type HouseholdSyncChange,
	type HouseholdSyncEntityKind,
	type HouseholdSyncMutation
} from '$lib/sync/household-contracts.js';
import { decodeHouseholdSyncAggregate } from '$lib/sync/household-entities.js';
import { pruneSyncRetentionBatch } from '$lib/server/maintenance/sync-retention.js';

import {
	COMMIT_RACED,
	JSON_IDENTITIES,
	JSON_IDS,
	MAX_COMMIT_ATTEMPTS,
	assertIdentifier,
	assertStatement,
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
import { D1UserSyncRepository } from './d1-repository.js';
import { RECIPE_VERSION_PENDING, ServerSyncUnavailable } from './errors.js';
import {
	guardsHold,
	ownPartsGuards,
	ownedRowGuard,
	partStatements,
	pickSnake,
	repeatsPartId,
	upsertOwned,
	withFreePartIds,
	type RowOwner
} from './owned-rows.js';
import {
	ACTIVE_MEMBER_SQL,
	OTHER_MEAL_FOLLOWS_SQL,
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
	requireCatalogRows,
	withStoredCatalogRows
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
		return [
			upsertOwned(
				database,
				'meals',
				{
					...pickSnake(aggregate, MEAL_PARENT_COLUMNS),
					...(following ? { title: null, source_recipe_id: null } : {}),
					followed_recipe_id: following ? String(aggregate.sourceRecipeId) : null
				},
				['household_id']
			),
			...partStatements(database, 'meal', { household_id: householdId }, aggregate)
		];
	}
	if (entityKind === 'meal_check_in') {
		return [
			upsertOwned(
				database,
				'meal_check_ins',
				{ ...pickSnake(aggregate, CHECK_IN_COLUMNS), household_id: householdId },
				['household_id', 'reporter_user_id']
			)
		];
	}
	const row = pickSnake(aggregate, HOUSEHOLD_TABLE_COLUMNS[entityKind]);
	if (entityKind === 'household') {
		return [upsertOwned(database, 'households', row, ['household_id'], 'household_id')];
	}
	return [
		upsertOwned(
			database,
			HOUSEHOLD_TABLES[entityKind],
			row,
			Object.keys(rowOwner(householdId, entityKind))
		)
	];
};

/** What a stored row of this kind holds when it is the household's to change. */
const rowOwner = (householdId: string, entityKind: HouseholdSyncEntityKind): RowOwner => ({
	household_id: householdId,
	...(isCatalogEntityKind(entityKind) ? { status: 'in_review' } : {})
});

/**
 * Hold while every row this record writes is new or the household's own, and a check-in's is also
 * its reporter's (spec §8.1).
 */
const ownershipGuards = (
	householdId: string,
	actorUserId: string,
	entityKind: HouseholdSyncEntityKind,
	aggregate: Record<string, unknown>
): CommitGuard[] => {
	// The household is the audience itself, and the record has to name it.
	if (entityKind === 'household') return [];
	const owner = rowOwner(householdId, entityKind);
	const id = String(aggregate.id);
	if (entityKind === 'meal_check_in') {
		return [
			ownedRowGuard('meal_check_ins', id, { ...owner, reporter_user_id: actorUserId }),
			ownedRowGuard('meals', String(aggregate.mealId), owner)
		];
	}
	return [
		ownedRowGuard(ENTITY_TABLES[entityKind], id, owner),
		...(entityKind === 'meal' ? ownPartsGuards('meal', aggregate) : [])
	];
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
 * household's latest sequence.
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
				 VALUES (?, ?, ?, 'household', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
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

/** A deleted entity's tombstone. Run it after the change that deletes it. */
const tombstoneStatement = (
	database: D1Database,
	deletion: {
		readonly householdId: string;
		readonly entityKind: HouseholdSyncEntityKind;
		readonly entityId: string;
		readonly clock: WinningClock;
		readonly expiresAt: string;
	}
): D1PreparedStatement =>
	database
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
			deletion.householdId,
			deletion.entityKind,
			deletion.entityId,
			deletion.clock.mutationId,
			deletion.clock.occurredAt,
			deletion.expiresAt
		);

/** What is left of a deleted meal. */
const mealPurge = (input: {
	readonly householdId: string;
	readonly mealId: string;
	readonly createdAt: unknown;
	readonly revision: number;
	readonly clock: WinningClock;
	readonly receivedAt: string;
	readonly expiresAt: string;
}) => ({
	schemaVersion: CURRENT_SCHEMA_VERSION,
	revision: input.revision,
	createdAt: input.createdAt,
	updatedAt: input.clock.occurredAt,
	deletedAt: input.clock.occurredAt,
	conflictClocks: { deletion: input.clock },
	id: input.mealId,
	householdId: input.householdId,
	purgedAt: input.receivedAt,
	retainUntil: input.expiresAt
});

const yearAfter = (instant: string): string =>
	new Date(Date.parse(instant) + 365 * 86_400_000).toISOString();

/** What a revocation commits with when a member leaves a household (spec §4.3). */
export interface DepartureCopies {
	/** The statements that end the leaver's followed meals' links, as household changes. */
	readonly statements: readonly D1PreparedStatement[];
	/** The household's head when its meals were read. The revocation commits only while it holds. */
	readonly guard: CommitGuard;
}

/** The recipes of the person bound to both `?`, with those of which only versions are left. */
const RECIPES_OF_SQL = `SELECT recipe_id FROM recipe_versions WHERE owner_user_id = ?
	UNION SELECT id FROM recipes WHERE owner_user_id = ?`;

/** The household's meals among these that follow a recipe. */
const readFollowingMeals = async (
	database: D1Database,
	householdId: string,
	mealIds: readonly string[]
): Promise<RecipeFollowingMeal[]> =>
	(
		await readSnapshotChanges(
			database,
			householdId,
			mealIds.map((entityId) => ({ entityKind: 'meal' as const, entityId }))
		)
	)
		.map(({ aggregate }) => aggregate as StoredMeal)
		.filter(isLiveMeal)
		.filter(isRecipeFollowingMeal);

/** What a meal is called when nothing of its recipe is left, and it never had a title of its own. */
const UNTITLED_MEAL = 'Meal';

/** The last title each of these meals had itself, while it wasn't following a recipe. */
const readLastTitles = async (
	database: D1Database,
	householdId: string,
	mealIds: readonly string[]
): Promise<Map<string, string>> => {
	if (mealIds.length === 0) return new Map();
	const title = `json_extract(payload, '$.payload.aggregate.title')`;
	const rows = await queryAll<{ entity_id: string; title: string }>(
		database,
		`SELECT entity_id, ${title} AS title, MAX(seq) AS seq FROM sync_changes
		 WHERE audience_kind = 'household' AND audience_id = ? AND entity_kind = 'meal'
		 AND entity_id IN (${JSON_IDS}) AND ${title} IS NOT NULL GROUP BY entity_id`,
		householdId,
		JSON.stringify(mealIds)
	);
	return new Map(rows.map((row) => [row.entity_id, row.title]));
};

/** A meal whose link to its recipe ends, and the content it keeps, if there is any left. */
interface EndedLink {
	readonly meal: RecipeFollowingMeal;
	readonly recipe: RecipeAggregate | undefined;
}

/**
 * The statements that turn each meal into a meal copy of its recipe, as a household change. A meal
 * without content keeps its place in the plan, with the last title it had. The batch fails when a
 * copy could not be stored whole.
 */
const linkEndingStatements = async (
	database: D1Database,
	input: {
		readonly householdId: string;
		readonly links: readonly EndedLink[];
		readonly actorUserId: string;
		readonly receivedAt: string;
	}
): Promise<D1PreparedStatement[]> => {
	const { householdId, links, actorUserId, receivedAt } = input;
	const [titles, liveRecipes] = await Promise.all([
		readLastTitles(
			database,
			householdId,
			links.filter(({ recipe }) => !recipe).map(({ meal }) => meal.id)
		),
		queryAll<{ id: string }>(
			database,
			`SELECT id FROM recipes WHERE id IN (${JSON_IDS})`,
			JSON.stringify([...new Set(links.map(({ meal }) => meal.sourceRecipeId))])
		).then((rows) => new Set(rows.map(({ id }) => id)))
	]);
	const copies = await withFreePartIds(
		database,
		await withStoredCatalogRows(
			database,
			links.map(({ meal, recipe }) =>
				recipe
					? copyRecipeIntoMeal(meal, recipe)
					: mealWithoutRecipe(meal, titles.get(meal.id) ?? UNTITLED_MEAL)
			)
		)
	);
	const originDeviceId = uuidv7();
	return links.flatMap(({ meal, recipe }, index) => {
		const clock = { occurredAt: receivedAt, originDeviceId, mutationId: uuidv7() };
		const revision = meal.revision + 1;
		const { aggregate } = decodeHouseholdSyncAggregate('meal', meal.id, householdId, {
			...(mergeMeal(meal, copies[index], MEAL_COPY_GROUPS, revision, clock) as object),
			// A purged recipe leaves no row for the copy's provenance to name (spec §5.3).
			sourceRecipeId: recipe && liveRecipes.has(meal.sourceRecipeId) ? meal.sourceRecipeId : null
		});
		return [
			...normalizedStatements(database, householdId, 'meal', aggregate),
			// A part of the copy whose ID another meal took meanwhile is not stored.
			assertStatement(database, ownPartsGuards('meal', aggregate)),
			...changeStatements(database, {
				householdId,
				entityKind: 'meal',
				entityId: meal.id,
				groups: MEAL_COPY_GROUPS,
				operation: 'upsert',
				revision,
				actorUserId,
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
};

/** Someone's stored recipes, by ID, each with the sequence of its last change. */
const readOwnRecipes = async (
	database: D1Database,
	ownerUserId: string,
	recipeIds: readonly string[]
): Promise<Map<string, { readonly recipe: RecipeAggregate; readonly sequence: number }>> => {
	const changes = await new D1UserSyncRepository(database).readEntities(
		ownerUserId,
		[...new Set(recipeIds)].map((entityId) => ({ entityKind: 'recipe' as const, entityId }))
	);
	return new Map(
		changes.flatMap(({ aggregate, sequence }) =>
			Schema.is(RecipeAggregateSchema)(aggregate)
				? [[aggregate.id, { recipe: aggregate, sequence }] as const]
				: []
		)
	);
};

/**
 * Turns the household's live recipe-following meals of the leaver's recipes into meal copies of
 * the versions they show (spec §4.3), so the household follows only its current members' recipes.
 * Each copy is a household change from the leaver, and reaches the remaining members through
 * household sync. Everything is read at the household's head, which a meal, check-in, timezone, or
 * shared-version write moves; the revocation commits these statements in its own batch, under the
 * returned guard. The batch fails when another household write lands first, when a copy could not be
 * stored whole, and when any link to the leaver's recipes would remain. Then it is planned again.
 *
 * A departure never waits for content. A copy shows, in this order, the version the meal resolves to
 * without the check-ins whose version D1 can't show, the newest version there is, and the recipe
 * itself. A meal that none of these can fill keeps only its place in the plan and a title. This is
 * for a leaver who is still an active member; {@link endLeftoverLinks} is for anyone else.
 */
export const departureCopies = async (
	database: D1Database,
	input: {
		readonly householdId: string;
		readonly leaverUserId: string;
		readonly receivedAt: string;
	}
): Promise<DepartureCopies> => {
	const { householdId, leaverUserId, receivedAt } = input;
	const guard = await readCommitGuard(database, HOUSEHOLD_HEAD_SQL, householdId);
	const followed = await queryAll<{ id: string }>(
		database,
		`SELECT id FROM meals WHERE household_id = ? AND deleted_at IS NULL
		 AND followed_recipe_id IN (${RECIPES_OF_SQL})`,
		householdId,
		leaverUserId,
		leaverUserId
	);
	if (followed.length === 0) return { statements: [], guard };
	const meals = await readFollowingMeals(
		database,
		householdId,
		followed.map(({ id }) => id)
	);
	const contextOf = await loadMealResolution(database, householdId, meals);
	const shown = new Map(
		meals.map((meal) => {
			const context = contextOf(meal);
			const content = new Set(context.versions.filter(isContentVersion).map(({ id }) => id));
			const checkIns = context.checkIns.filter(
				({ recipeVersionId }) => recipeVersionId !== null && content.has(recipeVersionId)
			);
			const version =
				resolveMealVersion(meal, { ...context, checkIns }) ??
				newestContentVersion(context.versions);
			return [meal.id, version?.recipe];
		})
	);
	const recipes = await readOwnRecipes(
		database,
		leaverUserId,
		meals.filter(({ id }) => !shown.get(id)).map(({ sourceRecipeId }) => sourceRecipeId)
	);
	const statements = [
		...(await linkEndingStatements(database, {
			householdId,
			links: meals.map((meal) => ({
				meal,
				recipe: shown.get(meal.id) ?? recipes.get(meal.sourceRecipeId)?.recipe
			})),
			actorUserId: leaverUserId,
			receivedAt
		})),
		assertStatement(database, [
			{
				sql: `(EXISTS (SELECT 1 FROM meals WHERE household_id = ? AND deleted_at IS NULL
					AND followed_recipe_id IN (${RECIPES_OF_SQL})))`,
				binds: [householdId, leaverUserId, leaverUserId],
				value: 0
			}
		])
	];
	return { statements, guard };
};

/**
 * Leftover links: live meals that follow a recipe of someone who is not an active member of their
 * household. `within` narrows down the meals.
 */
const leftoverLinksSql = (within: string): string => `SELECT f.id AS meal_id, f.household_id,
	f.followed_recipe_id AS recipe_id, f.owner_user_id
	FROM (SELECT m.id, m.household_id, m.followed_recipe_id, COALESCE(
	  (SELECT owner_user_id FROM recipes WHERE id = m.followed_recipe_id),
	  (SELECT owner_user_id FROM recipe_versions WHERE recipe_id = m.followed_recipe_id LIMIT 1)
	 ) AS owner_user_id
	 FROM meals m WHERE m.followed_recipe_id IS NOT NULL AND m.deleted_at IS NULL AND ${within}) f
	LEFT JOIN household_memberships hm ON hm.household_id = f.household_id
	 AND hm.workos_user_id = f.owner_user_id
	WHERE hm.status IS NOT 'active'`;

/**
 * The sequence of the last household change that the owner of the leftover link `l` made, or 0. Only
 * a member makes those, and every edit the household received is one. So what D1 stored before it was
 * stored before the owner left, whatever any clock said.
 */
const LAST_AS_MEMBER_SQL = `MAX(
	COALESCE((SELECT c.seq FROM sync_changes c
	 WHERE c.audience_kind = 'household' AND c.audience_id = l.household_id
	  AND c.actor_user_id = l.owner_user_id ORDER BY c.seq DESC LIMIT 1), 0),
	COALESCE((SELECT MAX(v.last_sequence) FROM sync_entity_versions v
	 WHERE v.audience_kind = 'household' AND v.audience_id = l.household_id
	  AND v.winning_actor_user_id = l.owner_user_id), 0))`;

/** The latest content of the recipe of the leftover link `l` that D1 stored before `l.member_until`. */
const LAST_SHARED_RECIPE_SQL = `(SELECT recipe FROM (
	SELECT r.recipe AS recipe, v.last_sequence AS sequence FROM recipe_versions r
	 JOIN sync_entity_versions v ON v.audience_kind = 'user' AND v.audience_id = r.owner_user_id
	  AND v.entity_kind = 'recipeVersion' AND v.entity_id = r.id
	 WHERE r.recipe_id = l.recipe_id AND r.recipe IS NOT NULL
	UNION ALL
	SELECT json_extract(c.payload, '$.payload.aggregate'), c.seq FROM sync_changes c
	 WHERE c.audience_kind = 'user' AND c.audience_id = l.owner_user_id
	  AND c.entity_kind = 'recipe' AND c.entity_id = l.recipe_id
	  AND json_extract(c.payload, '$.payload.aggregate.ingredients') IS NOT NULL
	) WHERE sequence < l.member_until ORDER BY sequence DESC LIMIT 1)`;

const decodeRecipe = Schema.decodeUnknownOption(Schema.parseJson(RecipeAggregateSchema));

/** A copy can take many statements, and D1 limits how many one request may run. */
const LEFTOVER_LINKS_PER_BATCH = 10;

/**
 * Ends one batch of the household's leftover links, or only of those to `ownerUserId`'s recipes, and
 * returns how many are left. Each meal becomes a copy of the latest content D1 stored while the owner
 * was a member. When neither a version nor the change log still has that, the recipe's own row
 * serves, if it hasn't changed since. The batch fails when that row changes meanwhile.
 */
const endSomeLeftoverLinks = async (
	database: D1Database,
	input: {
		readonly householdId: string;
		readonly ownerUserId?: string;
		readonly receivedAt: string;
	}
): Promise<number> => {
	const { householdId, ownerUserId, receivedAt } = input;
	const leftover = `${leftoverLinksSql('m.household_id = ?')}
		${ownerUserId === undefined ? '' : 'AND f.owner_user_id = ?'}`;
	const binds = [householdId, ...(ownerUserId === undefined ? [] : [ownerUserId])];
	const remaining = (value: number): CommitGuard => ({
		sql: `(SELECT COUNT(*) FROM (${leftover}))`,
		binds,
		value
	});
	for (let attempt = 1; ; attempt += 1) {
		const head = await readCommitGuard(database, HOUSEHOLD_HEAD_SQL, householdId);
		const rows = await queryAll<{
			meal_id: string;
			recipe_id: string;
			owner_user_id: string | null;
			member_until: number;
			recipe: string | null;
			total: number;
		}>(
			database,
			`SELECT l.*, ${LAST_SHARED_RECIPE_SQL} AS recipe FROM (
			  SELECT l.*, ${LAST_AS_MEMBER_SQL} AS member_until, COUNT(*) OVER () AS total
			  FROM (${leftover}) l ORDER BY l.meal_id LIMIT ?) l`,
			...binds,
			LEFTOVER_LINKS_PER_BATCH
		);
		if (rows.length === 0) return 0;
		const recipes = new Map(
			rows.map(({ meal_id, recipe }) => [meal_id, Option.getOrUndefined(decodeRecipe(recipe))])
		);
		const unchanged: CommitGuard[] = [];
		const bare = rows.filter(({ meal_id }) => recipes.get(meal_id) === undefined);
		for (const [owner, links] of Map.groupBy(bare, ({ owner_user_id }) => owner_user_id)) {
			if (owner === null) continue;
			const own = await readOwnRecipes(
				database,
				owner,
				links.map(({ recipe_id }) => recipe_id)
			);
			for (const { meal_id, recipe_id, member_until } of links) {
				const stored = own.get(recipe_id);
				if (stored === undefined || stored.sequence >= member_until) continue;
				recipes.set(meal_id, stored.recipe);
				unchanged.push({
					sql: entityHeadSql('user'),
					binds: [owner, 'recipe', recipe_id],
					value: stored.sequence
				});
			}
		}
		const meals = await readFollowingMeals(database, householdId, [...recipes.keys()]);
		const statements = await linkEndingStatements(database, {
			householdId,
			links: meals.map((meal) => ({ meal, recipe: recipes.get(meal.id) })),
			// Not the owner: they aren't a member, and their last change tells until when they were.
			actorUserId: householdId,
			receivedAt
		});
		const { total } = rows[0]!;
		const left = total - rows.length;
		try {
			await database.batch([
				assertStatement(database, [head, remaining(total), ...unchanged]),
				...statements,
				assertStatement(database, [remaining(left)])
			]);
			return left;
		} catch (error) {
			if (attempt === MAX_COMMIT_ATTEMPTS) throw error;
		}
	}
};

/**
 * Ends the leftover links to `ownerUserId`'s recipes in the household. A departure leaves none
 * itself. Those from before that rule end each night, and before their owner becomes an active
 * member again, which would share everything they edited while away.
 */
export const endLeftoverLinks = async (
	database: D1Database,
	input: {
		readonly householdId: string;
		readonly ownerUserId: string;
		readonly receivedAt: string;
	}
): Promise<void> => {
	let left: number;
	do left = await endSomeLeftoverLinks(database, input);
	while (left > 0);
};

const LEFTOVER_LINKS_JOB = 'leftover_links';

/**
 * The nightly part: ends one batch of leftover links in each of up to `limit` households. It goes on
 * after the household where the last night stopped, whether or not that one failed, so none can hold
 * up the others.
 */
export const endAllLeftoverLinks = async (
	database: D1Database,
	receivedAt: string,
	limit = 20
): Promise<{ readonly ended: number; readonly failed: number }> => {
	const households = await queryAll<{ household_id: string }>(
		database,
		`SELECT household_id FROM (${leftoverLinksSql('1 = 1')}) GROUP BY household_id
		 ORDER BY household_id <= COALESCE(
		  (SELECT position FROM maintenance_cursors WHERE job = ?), ''), household_id LIMIT ?`,
		LEFTOVER_LINKS_JOB,
		limit
	);
	const result = { ended: 0, failed: 0 };
	for (const { household_id: householdId } of households) {
		// Stored first, so a household that ends the whole run doesn't get the next night as well.
		await database
			.prepare(
				`INSERT INTO maintenance_cursors (job, position) VALUES (?, ?)
				 ON CONFLICT(job) DO UPDATE SET position = excluded.position`
			)
			.bind(LEFTOVER_LINKS_JOB, householdId)
			.run();
		try {
			await endSomeLeftoverLinks(database, { householdId, receivedAt });
			result.ended += 1;
		} catch (cause) {
			result.failed += 1;
			console.error(
				JSON.stringify({
					event: 'leftover_links_failed',
					error: cause instanceof Error ? cause.name : 'UnknownError'
				})
			);
		}
	}
	return result;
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
			if (repeatsPartId(decodedIncoming.aggregate)) return rejected(PART_ID_REPEATED);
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
			input.mutation.operation === 'delete' ? yearAfter(input.receivedAt) : null;
		const isCheckIn = input.mutation.entityKind === 'meal_check_in';
		const cooked = isCheckIn
			? await this.cookedVersion(
					input.householdId,
					decodedIncoming.aggregate as unknown as MealCheckIn
				)
			: { recipeVersionId: null, guards: [] };
		const result =
			tombstoneExpiresAt !== null && input.mutation.entityKind === 'meal'
				? mealPurge({
						householdId: input.householdId,
						mealId: input.mutation.entityId,
						createdAt: decodedIncoming.aggregate.createdAt,
						revision,
						clock,
						receivedAt: input.receivedAt,
						expiresAt: tombstoneExpiresAt
					})
				: input.mutation.entityKind === 'meal'
					? mergeMeal(current, decodedIncoming.aggregate, acceptedGroups, revision, clock)
					: {
							...decodedIncoming.aggregate,
							// A device can still name a creator whose account has been deleted since.
							...(input.mutation.entityKind === 'household' && current
								? { createdByUserId: (current as Household).createdByUserId }
								: {}),
							...(isCheckIn ? { recipeVersionId: cooked.recipeVersionId } : {}),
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
		const { versions: sharedVersions } = following;
		const decodedResult = decodeHouseholdSyncAggregate(
			input.mutation.entityKind,
			input.mutation.entityId,
			input.householdId,
			sourceRecipePurged ? { ...(result as object), sourceRecipeId: null } : result
		);
		const ownership = ownershipGuards(
			input.householdId,
			input.actorUserId,
			input.mutation.entityKind,
			decodedResult.aggregate
		);
		const guards = [...ownership, ...following.guards, ...cooked.guards];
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
			...normalizedStatements(
				this.database,
				input.householdId,
				input.mutation.entityKind,
				decodedResult.aggregate
			),
			assertStatement(this.database, [
				{
					sql: ENTITY_HEAD_SQL,
					binds: [input.householdId, input.mutation.entityKind, input.mutation.entityId],
					value: head
				},
				...guards
			]),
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
				tombstoneExpiresAt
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
				tombstoneStatement(this.database, {
					householdId: input.householdId,
					entityKind: input.mutation.entityKind,
					entityId: input.mutation.entityId,
					clock,
					expiresAt: tombstoneExpiresAt
				})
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
			if (!(await guardsHold(this.database, ownership))) {
				return rejected(
					isCatalogEntityKind(input.mutation.entityKind)
						? CATALOG_ROW_NOT_EDITABLE
						: RECORD_NOT_OWNED
				);
			}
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

	/**
	 * The recipe version a check-in is stored with (spec §5.4): the one it names, when its meal can
	 * show that one. A meal that follows a recipe waits for a version of it that has not arrived, so
	 * the device retries. Any other name is left out, unless the check-in was stored with it and its
	 * meal has gone since, or lost its recipe. The guard holds while the meal has the recipe this was
	 * decided for.
	 */
	private async cookedVersion(
		householdId: string,
		{ id, mealId, recipeVersionId, deletedAt }: MealCheckIn
	): Promise<{
		readonly recipeVersionId: string | null;
		readonly guards: readonly CommitGuard[];
	}> {
		if (recipeVersionId === null) return { recipeVersionId, guards: [] };
		const row = await this.database
			.prepare(
				`SELECT m.followed_recipe_id AS follows, m.source_recipe_id AS copied,
				 v.recipe_id AS versioned, v.recipe IS NOT NULL AS shows,
				 EXISTS (SELECT 1 FROM meal_check_ins c WHERE c.id = ?1 AND c.household_id = ?4
				  AND c.recipe_version_id = ?3 AND (?2 IS NULL OR c.meal_id = ?2)) AS stored
				 FROM (SELECT 1) LEFT JOIN meals m ON m.id = ?2 AND m.household_id = ?4
				 LEFT JOIN recipe_versions v ON v.id = ?3`
			)
			.bind(id, mealId, recipeVersionId, householdId)
			.first<{
				follows: string | null;
				copied: string | null;
				versioned: string | null;
				shows: number;
				stored: number;
			}>();
		if (!row) return { recipeVersionId: null, guards: [] };
		const { follows, copied, versioned, shows, stored } = row;
		if (follows !== null && versioned === null && deletedAt === null) {
			throw new ServerSyncUnavailable({
				code: RECIPE_VERSION_PENDING,
				message: 'The recipe version this check-in names is not in D1 yet.'
			});
		}
		const recipeId = follows ?? copied;
		const cooked = recipeId === null ? stored === 1 : versioned === recipeId && shows === 1;
		return {
			recipeVersionId: cooked ? recipeVersionId : null,
			guards:
				mealId === null
					? []
					: [
							{
								sql: `(SELECT COUNT(*) FROM meals WHERE id = ? AND household_id = ?
									AND COALESCE(followed_recipe_id, source_recipe_id) IS ?)`,
								binds: [mealId, householdId, recipeId],
								value: 1
							}
						]
		};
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
		const follows = await readCommitGuard(
			this.database,
			OTHER_MEAL_FOLLOWS_SQL,
			input.householdId,
			recipeId,
			input.mutation.entityId
		);
		if (follows.value === 1) return { versions: [], guards: [member, follows] };
		if (owner !== input.actorUserId) return { refusal: RECIPE_NOT_SHARED };
		return { versions, guards: [guard, member] };
	}

	async prune(input: { now: string; changeCutoff: string }): Promise<void> {
		await pruneSyncRetentionBatch(this.database, {
			audienceKind: 'household',
			...input
		});
	}
}
