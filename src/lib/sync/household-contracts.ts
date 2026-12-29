import { Schema } from 'effect';

import { DomainIdSchema, UtcInstantSchema } from '$lib/domain/contracts/primitives.js';
import {
	CURRENT_PROTOCOL_VERSION,
	CURRENT_SCHEMA_VERSION
} from '$lib/domain/contracts/versions.js';
import { GROCERY_ENTITY_KINDS } from '$lib/domain/groceries/schema.js';
import { CATALOG_ENTITY_KINDS } from '$lib/domain/taxonomy/schema.js';

import { MAX_MANIFEST_ENTRIES, MutationReceiptSchema } from './contracts.js';

/** Catalog kinds carry only the rows this household keeps to itself (spec §5.5). */
export const HOUSEHOLD_SYNC_ENTITY_KINDS = [
	'household',
	...CATALOG_ENTITY_KINDS,
	'meal',
	'meal_check_in',
	...GROCERY_ENTITY_KINDS,
	'householdAppliance',
	'householdFoodDisplayPreference',
	'householdUnitDisplayPreference'
] as const;

export const HouseholdSyncEntityKindSchema = Schema.Literal(...HOUSEHOLD_SYNC_ENTITY_KINDS);
export type HouseholdSyncEntityKind = typeof HouseholdSyncEntityKindSchema.Type;

/**
 * A recipe version shared with the household because one of its recipe-following meals follows the
 * recipe. Households only receive it: pushes never carry it (spec §8.7).
 */
export const HOUSEHOLD_SHARED_VERSION_KIND = 'recipeVersion' as const;

/**
 * Rejects a meal that starts following a recipe the writer does not own and the household does not
 * already receive, since following would share it (spec §8.7).
 */
export const RECIPE_NOT_SHARED = 'recipe_not_shared' as const;

/** Refuses a request whose changes need a permission this member's role lacks (spec §4.2). */
export const HOUSEHOLD_ROLE_REFUSED = 'household_permission_required' as const;

/**
 * What a household receives. It never pushes recipe versions, nor the catalog rows its members have
 * in review, which arrive under the same kinds as its own but without a `householdId` (spec §8.8).
 */
const HouseholdSyncChangeEntityKindSchema = Schema.Literal(
	...HOUSEHOLD_SYNC_ENTITY_KINDS,
	HOUSEHOLD_SHARED_VERSION_KIND
);

export const HouseholdSyncAudienceSchema = Schema.Struct({
	kind: Schema.Literal('household'),
	id: Schema.String.pipe(Schema.minLength(1))
});
export type HouseholdSyncAudience = typeof HouseholdSyncAudienceSchema.Type;

const CursorSchema = Schema.NonNegativeInt;
const NullableCursorSchema = Schema.NullOr(CursorSchema);
const ProtocolVersionSchema = Schema.Literal(CURRENT_PROTOCOL_VERSION);
const HouseholdEntityIdSchema = Schema.String.pipe(Schema.minLength(1));

export const HouseholdSyncMutationSchema = Schema.Struct({
	schemaVersion: Schema.Literal(CURRENT_SCHEMA_VERSION),
	mutationId: DomainIdSchema,
	originDeviceId: DomainIdSchema,
	entityKind: HouseholdSyncEntityKindSchema,
	entityId: HouseholdEntityIdSchema,
	conflictGroups: Schema.NonEmptyArray(Schema.String.pipe(Schema.minLength(1))),
	operation: Schema.Literal('upsert', 'delete'),
	occurredAt: UtcInstantSchema,
	aggregate: Schema.Unknown
});
export type HouseholdSyncMutation = typeof HouseholdSyncMutationSchema.Type;

export const HouseholdPushRequestSchema = Schema.Struct({
	protocolVersion: ProtocolVersionSchema,
	deviceId: DomainIdSchema,
	audience: HouseholdSyncAudienceSchema,
	baseCursor: NullableCursorSchema,
	mutations: Schema.Array(HouseholdSyncMutationSchema).pipe(Schema.maxItems(50))
});
export type HouseholdPushRequest = typeof HouseholdPushRequestSchema.Type;

export const HouseholdPushResponseSchema = Schema.Struct({
	protocolVersion: ProtocolVersionSchema,
	receipts: Schema.Array(MutationReceiptSchema),
	committedThrough: CursorSchema
});
export type HouseholdPushResponse = typeof HouseholdPushResponseSchema.Type;

export const HouseholdPullRequestSchema = Schema.Struct({
	protocolVersion: ProtocolVersionSchema,
	deviceId: DomainIdSchema,
	audience: HouseholdSyncAudienceSchema,
	after: CursorSchema,
	limit: Schema.Int.pipe(Schema.between(1, 100))
});
export type HouseholdPullRequest = typeof HouseholdPullRequestSchema.Type;

export const HouseholdSyncChangeSchema = Schema.Struct({
	sequence: CursorSchema,
	mutationId: DomainIdSchema,
	originDeviceId: DomainIdSchema,
	actorUserId: Schema.String.pipe(Schema.minLength(1)),
	entityKind: HouseholdSyncChangeEntityKindSchema,
	entityId: HouseholdEntityIdSchema,
	conflictGroups: Schema.NonEmptyArray(Schema.String.pipe(Schema.minLength(1))),
	operation: Schema.Literal('upsert', 'delete'),
	resultingRevision: Schema.NonNegativeInt,
	occurredAt: UtcInstantSchema,
	receivedAt: UtcInstantSchema,
	aggregate: Schema.Unknown,
	tombstoneExpiresAt: Schema.NullOr(UtcInstantSchema),
	/** Present when this upsert brought back a tombstoned entity (spec §8.5). */
	reinstated: Schema.optional(Schema.Literal(true))
});
export type HouseholdSyncChange = typeof HouseholdSyncChangeSchema.Type;

export const HouseholdPullResponseSchema = Schema.Struct({
	protocolVersion: ProtocolVersionSchema,
	changes: Schema.Array(HouseholdSyncChangeSchema),
	throughSequence: CursorSchema,
	retainedFloor: CursorSchema,
	bootstrapGeneration: Schema.Int.pipe(Schema.greaterThan(0)),
	hasMore: Schema.Boolean
});
export type HouseholdPullResponse = typeof HouseholdPullResponseSchema.Type;

export const HouseholdSnapshotManifestEntrySchema = Schema.Struct({
	entityKind: HouseholdSyncEntityKindSchema,
	entityId: HouseholdEntityIdSchema,
	revision: Schema.NonNegativeInt,
	updatedAt: UtcInstantSchema,
	previousServerAck: Schema.Boolean
});
export type HouseholdSnapshotManifestEntry = typeof HouseholdSnapshotManifestEntrySchema.Type;

export const HouseholdBootstrapRequestSchema = Schema.Struct({
	protocolVersion: ProtocolVersionSchema,
	deviceId: DomainIdSchema,
	audience: HouseholdSyncAudienceSchema,
	manifest: Schema.Array(HouseholdSnapshotManifestEntrySchema).pipe(
		Schema.maxItems(MAX_MANIFEST_ENTRIES)
	),
	afterEntityKey: Schema.NullOr(Schema.String),
	limit: Schema.Int.pipe(Schema.between(1, 100))
});
export type HouseholdBootstrapRequest = typeof HouseholdBootstrapRequestSchema.Type;

export const HouseholdReconciliationInstructionSchema = Schema.Struct({
	entityKind: HouseholdSyncEntityKindSchema,
	entityId: HouseholdEntityIdSchema,
	action: Schema.Literal('delete_acknowledged_absence', 'keep_for_backfill')
});
export type HouseholdReconciliationInstruction =
	typeof HouseholdReconciliationInstructionSchema.Type;

export const HouseholdBootstrapResponseSchema = Schema.Struct({
	protocolVersion: ProtocolVersionSchema,
	aggregates: Schema.Array(HouseholdSyncChangeSchema),
	instructions: Schema.Array(HouseholdReconciliationInstructionSchema),
	throughSequence: CursorSchema,
	retainedFloor: CursorSchema,
	bootstrapGeneration: Schema.Int.pipe(Schema.greaterThan(0)),
	hasMore: Schema.Boolean,
	nextEntityKey: Schema.NullOr(Schema.String),
	/** The household's active members, on the first page. */
	memberUserIds: Schema.optional(Schema.Array(Schema.String))
});
export type HouseholdBootstrapResponse = typeof HouseholdBootstrapResponseSchema.Type;

export const HouseholdBackfillCheckpointSchema = Schema.Struct({
	entityKind: HouseholdSyncEntityKindSchema,
	lastAggregateId: Schema.NullOr(HouseholdEntityIdSchema),
	processedCount: Schema.NonNegativeInt,
	priorityBoundary: Schema.NullOr(Schema.String)
});
export type HouseholdBackfillCheckpoint = typeof HouseholdBackfillCheckpointSchema.Type;

export const HouseholdBackfillRequestSchema = Schema.Struct({
	protocolVersion: ProtocolVersionSchema,
	deviceId: DomainIdSchema,
	audience: HouseholdSyncAudienceSchema,
	checkpoint: HouseholdBackfillCheckpointSchema,
	mutations: Schema.Array(HouseholdSyncMutationSchema).pipe(Schema.maxItems(25))
});
export type HouseholdBackfillRequest = typeof HouseholdBackfillRequestSchema.Type;

export const HouseholdBackfillResponseSchema = Schema.Struct({
	protocolVersion: ProtocolVersionSchema,
	receipts: Schema.Array(MutationReceiptSchema),
	committedThrough: CursorSchema,
	checkpoint: HouseholdBackfillCheckpointSchema
});
export type HouseholdBackfillResponse = typeof HouseholdBackfillResponseSchema.Type;
