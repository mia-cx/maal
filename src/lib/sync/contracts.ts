import { Data, Schema } from 'effect';

import {
	DomainIdSchema,
	UtcInstantSchema,
	type UtcInstant
} from '$lib/domain/contracts/primitives.js';
import {
	CURRENT_PROTOCOL_VERSION,
	CURRENT_SCHEMA_VERSION
} from '$lib/domain/contracts/versions.js';
import { CATALOG_ENTITY_KINDS } from '$lib/domain/taxonomy/schema.js';

/** Catalog kinds carry only the rows this person submitted, while they are in review (spec §5.5). */
export const USER_SYNC_ENTITY_KINDS = [
	'recipe',
	'recipeVersion',
	...CATALOG_ENTITY_KINDS,
	'userFoodPreference',
	'userFoodDisplayPreference',
	'userUnitDisplayPreference'
] as const;

export const UserSyncEntityKindSchema = Schema.Literal(...USER_SYNC_ENTITY_KINDS);
export type UserSyncEntityKind = typeof UserSyncEntityKindSchema.Type;

/** Rejects a push that would rewrite or delete a recipe version, which is immutable (spec §8.7). */
export const RECIPE_VERSION_IMMUTABLE = 'recipe_version_immutable' as const;

/** Rejects a recipe or version whose recipe belongs to another user (spec §8.1, §8.7). */
export const RECIPE_NOT_OWNED = 'recipe_not_owned' as const;

/** Rejects a recipe, version, or meal that gives two of its lines or other parts one ID (spec §8.1). */
export const PART_ID_REPEATED = 'part_id_repeated' as const;

/**
 * Rejects a record that names something D1 doesn't have, such as an alias of an unknown food. It says
 * the same about what the writer may not know of. Nothing remembers this answer: the device sends the
 * record again while what it names may still arrive (spec §8.6).
 */
export const REFERENCE_MISSING = 'reference_missing' as const;

/** Rejects a record that D1 will never take as it is (spec §8.6). */
export const RECORD_NOT_STORABLE = 'record_not_storable' as const;

/** Rejects a record whose stored row belongs to someone else, or to another household (spec §8.1). */
export const RECORD_NOT_OWNED = 'record_not_owned' as const;

/**
 * Rejects a push of a shared food, unit, alias, or weight that is not the writer's own row in
 * review. Only approval changes what everyone sees (spec §5.5).
 */
export const CATALOG_ROW_NOT_EDITABLE = 'catalog_row_not_editable' as const;

export const UserSyncAudienceSchema = Schema.Struct({
	kind: Schema.Literal('user'),
	id: Schema.String.pipe(Schema.minLength(1))
});
export type UserSyncAudience = typeof UserSyncAudienceSchema.Type;

const CursorSchema = Schema.NonNegativeInt;
const NullableCursorSchema = Schema.NullOr(CursorSchema);
const ProtocolVersionSchema = Schema.Literal(CURRENT_PROTOCOL_VERSION);

export const SyncMutationSchema = Schema.Struct({
	schemaVersion: Schema.Literal(CURRENT_SCHEMA_VERSION),
	mutationId: DomainIdSchema,
	originDeviceId: DomainIdSchema,
	entityKind: UserSyncEntityKindSchema,
	entityId: DomainIdSchema,
	conflictGroups: Schema.NonEmptyArray(Schema.String.pipe(Schema.minLength(1))),
	operation: Schema.Literal('upsert', 'delete'),
	occurredAt: UtcInstantSchema,
	aggregate: Schema.Unknown
});
export type SyncMutation = typeof SyncMutationSchema.Type;

export const PushRequestSchema = Schema.Struct({
	protocolVersion: ProtocolVersionSchema,
	deviceId: DomainIdSchema,
	audience: UserSyncAudienceSchema,
	baseCursor: NullableCursorSchema,
	mutations: Schema.Array(SyncMutationSchema).pipe(Schema.maxItems(50))
});
export type PushRequest = typeof PushRequestSchema.Type;

/**
 * The ID the server holds the record under, when that isn't the one that was sent: another device
 * made the same thing first (spec §8.2).
 */
const StoredIdField = { storedEntityId: Schema.optional(DomainIdSchema) };

export const MutationReceiptSchema = Schema.Union(
	Schema.Struct({
		...StoredIdField,
		mutationId: DomainIdSchema,
		status: Schema.Literal('accepted', 'duplicate'),
		sequence: CursorSchema,
		resultingRevision: Schema.NonNegativeInt
	}),
	Schema.Struct({
		...StoredIdField,
		mutationId: DomainIdSchema,
		status: Schema.Literal('rejected'),
		sequence: Schema.Null,
		resultingRevision: Schema.Null,
		errorCode: Schema.String.pipe(Schema.minLength(1))
	})
);
export type MutationReceipt = typeof MutationReceiptSchema.Type;

export const PushResponseSchema = Schema.Struct({
	protocolVersion: ProtocolVersionSchema,
	receipts: Schema.Array(MutationReceiptSchema),
	committedThrough: CursorSchema
});
export type PushResponse = typeof PushResponseSchema.Type;

export const PullRequestSchema = Schema.Struct({
	protocolVersion: ProtocolVersionSchema,
	deviceId: DomainIdSchema,
	audience: UserSyncAudienceSchema,
	after: CursorSchema,
	limit: Schema.Int.pipe(Schema.between(1, 100))
});
export type PullRequest = typeof PullRequestSchema.Type;

export const SyncChangeSchema = Schema.Struct({
	sequence: CursorSchema,
	mutationId: DomainIdSchema,
	originDeviceId: DomainIdSchema,
	entityKind: UserSyncEntityKindSchema,
	entityId: DomainIdSchema,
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
export type SyncChange = typeof SyncChangeSchema.Type;

export const PullResponseSchema = Schema.Struct({
	protocolVersion: ProtocolVersionSchema,
	changes: Schema.Array(SyncChangeSchema),
	throughSequence: CursorSchema,
	retainedFloor: CursorSchema,
	bootstrapGeneration: Schema.Int.pipe(Schema.greaterThan(0)),
	hasMore: Schema.Boolean
});
export type PullResponse = typeof PullResponseSchema.Type;

export const SnapshotManifestEntrySchema = Schema.Struct({
	entityKind: UserSyncEntityKindSchema,
	entityId: DomainIdSchema,
	revision: Schema.NonNegativeInt,
	updatedAt: UtcInstantSchema,
	previousServerAck: Schema.Boolean
});
export type SnapshotManifestEntry = typeof SnapshotManifestEntrySchema.Type;

/** The most records one bootstrap request can list. A device that holds more lists them in parts. */
export const MAX_MANIFEST_ENTRIES = 5_000;

export const BootstrapRequestSchema = Schema.Struct({
	protocolVersion: ProtocolVersionSchema,
	deviceId: DomainIdSchema,
	audience: UserSyncAudienceSchema,
	manifest: Schema.Array(SnapshotManifestEntrySchema).pipe(Schema.maxItems(MAX_MANIFEST_ENTRIES)),
	afterEntityKey: Schema.NullOr(Schema.String),
	limit: Schema.Int.pipe(Schema.between(1, 100))
});
export type BootstrapRequest = typeof BootstrapRequestSchema.Type;

export const ReconciliationInstructionSchema = Schema.Struct({
	entityKind: UserSyncEntityKindSchema,
	entityId: DomainIdSchema,
	action: Schema.Literal('delete_acknowledged_absence', 'keep_for_backfill')
});
export type ReconciliationInstruction = typeof ReconciliationInstructionSchema.Type;

export const BootstrapResponseSchema = Schema.Struct({
	protocolVersion: ProtocolVersionSchema,
	aggregates: Schema.Array(SyncChangeSchema),
	instructions: Schema.Array(ReconciliationInstructionSchema),
	throughSequence: CursorSchema,
	retainedFloor: CursorSchema,
	bootstrapGeneration: Schema.Int.pipe(Schema.greaterThan(0)),
	hasMore: Schema.Boolean,
	nextEntityKey: Schema.NullOr(Schema.String)
});
export type BootstrapResponse = typeof BootstrapResponseSchema.Type;

export const BackfillCheckpointSchema = Schema.Struct({
	entityKind: UserSyncEntityKindSchema,
	lastAggregateId: Schema.NullOr(DomainIdSchema),
	processedCount: Schema.NonNegativeInt
});
export type BackfillCheckpoint = typeof BackfillCheckpointSchema.Type;

export const BackfillRequestSchema = Schema.Struct({
	protocolVersion: ProtocolVersionSchema,
	deviceId: DomainIdSchema,
	audience: UserSyncAudienceSchema,
	checkpoint: BackfillCheckpointSchema,
	mutations: Schema.Array(SyncMutationSchema).pipe(Schema.maxItems(25))
});
export type BackfillRequest = typeof BackfillRequestSchema.Type;

export const BackfillResponseSchema = Schema.Struct({
	protocolVersion: ProtocolVersionSchema,
	receipts: Schema.Array(MutationReceiptSchema),
	committedThrough: CursorSchema,
	checkpoint: BackfillCheckpointSchema
});
export type BackfillResponse = typeof BackfillResponseSchema.Type;

export const SyncErrorPayloadSchema = Schema.Struct({
	protocolVersion: ProtocolVersionSchema,
	error: Schema.Struct({
		_tag: Schema.Literal(
			'SyncUnauthenticated',
			'SyncIdentityMismatch',
			'SyncCapabilityDenied',
			'SyncPermissionDenied',
			'SyncBootstrapRequired',
			'SyncMalformedRequest',
			'SyncUnavailable'
		),
		code: Schema.String.pipe(Schema.minLength(1)),
		retainedFloor: Schema.optional(CursorSchema),
		bootstrapGeneration: Schema.optional(Schema.Int.pipe(Schema.greaterThan(0))),
		/** Until when the account can be restored; present while it is being deleted. */
		recoverableUntil: Schema.optional(UtcInstantSchema)
	})
});
export type SyncErrorPayload = typeof SyncErrorPayloadSchema.Type;

interface SyncFailureFields {
	readonly code: string;
	readonly message: string;
}

export class SyncDecodeError extends Data.TaggedError('SyncDecodeError')<SyncFailureFields> {}
export class SyncTransportError extends Data.TaggedError('SyncTransportError')<
	SyncFailureFields & { readonly retryable: boolean }
> {}
export class SyncUnauthenticated extends Data.TaggedError('SyncUnauthenticated')<
	SyncFailureFields & { readonly recoverableUntil?: UtcInstant | undefined }
> {}
export class SyncCapabilityDenied extends Data.TaggedError(
	'SyncCapabilityDenied'
)<SyncFailureFields> {}
export class SyncPermissionDenied extends Data.TaggedError(
	'SyncPermissionDenied'
)<SyncFailureFields> {}
export class SyncBootstrapRequired extends Data.TaggedError('SyncBootstrapRequired')<
	SyncFailureFields & { readonly retainedFloor: number; readonly bootstrapGeneration: number }
> {}
export class SyncLeaseLost extends Data.TaggedError('SyncLeaseLost')<SyncFailureFields> {}
