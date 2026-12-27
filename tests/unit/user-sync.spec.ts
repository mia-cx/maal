import 'fake-indexeddb/auto';

import Dexie from 'dexie';
import { Schema } from 'effect';
import { uuidv7 } from 'uuidv7';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { openMaalDatabase, type MaalDatabase } from '$lib/client/local/database.js';
import { acquireSyncLease, renewSyncLease } from '$lib/client/local/leases.js';
import type { OutboxRecord } from '$lib/client/local/records.js';
import { coalesceOutbox, coveredRows, type OutboxAggregate } from '$lib/client/sync/outbox.js';
import {
	BACKFILL_SINGLE_RECORD_MAX_BYTES,
	FOREGROUND_PULL_INTERVAL_MS,
	applyUserMutationReceipts,
	applyUserPullPage,
	buildUserSnapshotManifest,
	createUserSyncCoordinator,
	applyUserBootstrap,
	startDeviceSync,
	type UserSyncEnvironment,
	type UserSyncTransport
} from '$lib/client/sync/index.js';
import { createRecipeFromEditor } from '$lib/client/recipes/commands.js';
import { deleteTaxonomyRecord, upsertTaxonomyRecord } from '$lib/client/taxonomy/commands.js';
import { CURRENT_PROTOCOL_VERSION } from '$lib/domain/contracts/versions.js';
import { UnitAliasSchema, type UnitAlias } from '$lib/domain/taxonomy/schema.js';
import {
	BootstrapRequestSchema,
	PullResponseSchema,
	SyncBootstrapRequired,
	SyncCapabilityDenied,
	SyncPermissionDenied,
	SyncTransportError,
	SyncUnauthenticated,
	type BackfillRequest,
	type BootstrapRequest,
	type BootstrapResponse,
	type PullRequest,
	type PushRequest,
	type SyncChange
} from '$lib/sync/contracts.js';
import { incomingWinsHistoricalConflict } from '$lib/server/sync/reconciliation.js';
import {
	bootstrapUserSync,
	pullUserSync,
	pushUserSync,
	reconciliationInstructions,
	syncEntityKey,
	type UserSyncRepository
} from '$lib/server/sync/index.js';

const databases: MaalDatabase[] = [];
const timestamp = '2026-08-21T12:00:00.000Z' as const;
const userId = 'user_alice';
const authSlotId = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const userScope = { authSlotId, workosUserId: userId };

beforeEach(() => {
	// Pin subscription validity without intercepting Dexie or coordinator timers.
	vi.useFakeTimers({ toFake: ['Date'] });
	vi.setSystemTime(new Date(timestamp));
});

const openDatabase = async (): Promise<MaalDatabase> => {
	const database = await openMaalDatabase(`user-sync-${crypto.randomUUID()}`);
	databases.push(database);
	return database;
};

afterEach(async () => {
	for (const database of databases) {
		const name = database.name;
		database.close();
		await Dexie.delete(name);
	}
	databases.length = 0;
	vi.useRealTimers();
});

const environment = (
	overrides: Partial<{ online: boolean; visible: boolean; saveData: boolean }> = {}
): UserSyncEnvironment => ({
	isOnline: () => overrides.online ?? true,
	isVisible: () => overrides.visible ?? true,
	isSaveDataEnabled: () => overrides.saveData ?? true,
	on: () => () => undefined
});

const userUnit = (overrides: Partial<UnitAlias> = {}): UnitAlias =>
	Schema.decodeUnknownSync(UnitAliasSchema)({
		id: uuidv7(),
		status: 'in_review',
		source: 'community',
		submittedByUserId: userId,
		correctsId: null,
		unitId: 'grams',
		baseUnitId: 'grams',
		alias: 'my spoon',
		pluralAlias: null,
		locale: 'en-NL',
		sourceDomain: null,
		defaultForLocale: false,
		schemaVersion: 1,
		revision: 1,
		createdAt: timestamp,
		updatedAt: timestamp,
		deletedAt: null,
		conflictClocks: {},
		...overrides
	});

const seedPaidProfile = async (database: MaalDatabase): Promise<void> => {
	await database.authSlots.put({
		authSlotId,
		profileId: 'profile_alice',
		workosUserId: userId,
		sessionState: 'authenticated',
		lastRefreshedAt: timestamp,
		lastVerifiedAt: timestamp,
		nextRetryAt: null,
		retryCount: 0
	});
	await database.memberships.put({
		membershipId: 'membership_alice',
		householdId: 'household_paid',
		workosUserId: userId,
		roleSlug: 'admin',
		permissions: ['recipes:read', 'recipes:write'],
		status: 'active',
		directoryManaged: false,
		workosCreatedAt: timestamp,
		lastVerifiedAt: timestamp,
		updatedAt: timestamp,
		source: 'workos',
		detachedAt: null,
		denialCode: null
	});
	await database.billingCapabilities.put({
		householdId: 'household_paid',
		state: 'enabled',
		stripeStatus: 'active',
		subscriberUserId: userId,
		stripePriceId: 'price_test',
		currentPeriodEnd: '2026-09-21T12:00:00.000Z',
		interruptionStartedAt: null,
		graceUntil: null,
		validUntil: '2026-09-21T12:00:00.000Z',
		cancelAtPeriodEnd: false,
		stale: false,
		source: 'stripe-d1'
	});
};

const emptyPull = (after = 0) => ({
	protocolVersion: CURRENT_PROTOCOL_VERSION,
	changes: [],
	throughSequence: after,
	retainedFloor: 0,
	bootstrapGeneration: 1,
	hasMore: false
});

const noOpTransport = (): UserSyncTransport => ({
	pull: async (_slot, request) => emptyPull(request.after),
	push: async () => ({ protocolVersion: 1, receipts: [], committedThrough: 0 }),
	bootstrap: async () => ({
		protocolVersion: 1,
		aggregates: [],
		instructions: [],
		throughSequence: 0,
		retainedFloor: 0,
		bootstrapGeneration: 1,
		hasMore: false,
		nextEntityKey: null
	}),
	backfill: async (_slot, request) => ({
		protocolVersion: 1,
		receipts: [],
		committedThrough: 0,
		checkpoint: request.checkpoint
	})
});

describe('versioned user sync contracts', () => {
	test('rejects unknown protocol versions and malformed complete aggregates', () => {
		expect(() =>
			Schema.decodeUnknownSync(PullResponseSchema)({ ...emptyPull(), protocolVersion: 2 })
		).toThrow();
		expect(() => Schema.decodeUnknownSync(UnitAliasSchema)({ ...userUnit(), alias: '' })).toThrow();
	});
});

describe('foreground user coordinator', () => {
	test('applies entity-key bootstrap pages whose commit sequences are not monotonic', async () => {
		const database = await openDatabase();
		const [firstId, secondId] = [uuidv7(), uuidv7()].toSorted();
		const first = userUnit({ id: firstId, alias: 'first spoon' });
		const second = userUnit({ id: secondId, alias: 'second spoon' });

		await applyUserBootstrap(database, userScope, {
			protocolVersion: 1,
			aggregates: [
				{
					sequence: 2,
					mutationId: uuidv7(),
					originDeviceId: uuidv7(),
					entityKind: 'unitAlias',
					entityId: firstId,
					conflictGroups: ['row'],
					operation: 'upsert',
					resultingRevision: 1,
					occurredAt: timestamp,
					receivedAt: timestamp,
					aggregate: first,
					tombstoneExpiresAt: null
				},
				{
					sequence: 1,
					mutationId: uuidv7(),
					originDeviceId: uuidv7(),
					entityKind: 'unitAlias',
					entityId: secondId,
					conflictGroups: ['row'],
					operation: 'upsert',
					resultingRevision: 1,
					occurredAt: timestamp,
					receivedAt: timestamp,
					aggregate: second,
					tombstoneExpiresAt: null
				}
			],
			instructions: [],
			throughSequence: 2,
			retainedFloor: 0,
			bootstrapGeneration: 1,
			hasMore: false,
			nextEntityKey: null
		});

		expect(await database.unitAliases.bulkGet([firstId, secondId])).toEqual([first, second]);
	});

	test('proves routine free use generates zero sync Worker or D1 transport requests', async () => {
		const database = await openDatabase();
		const row = userUnit();
		await database.unitAliases.put(row);
		await database.outbox.put({
			mutationId: uuidv7(),
			authSlotId,
			scopeKind: 'user',
			scopeId: userId,
			status: 'pending',
			occurredAt: timestamp,
			aggregateId: row.id,
			entityKind: 'unitAlias',
			conflictGroup: 'row',
			operation: 'upsert',
			originDeviceId: uuidv7(),
			payload: {},
			nextAttemptAt: timestamp,
			attempts: 0
		});
		const transport = noOpTransport();
		const pull = vi.spyOn(transport, 'pull');
		const push = vi.spyOn(transport, 'push');
		const bootstrap = vi.spyOn(transport, 'bootstrap');
		const backfill = vi.spyOn(transport, 'backfill');
		const coordinator = createUserSyncCoordinator({
			database,
			authSlotId,
			workosUserId: userId,
			transport,
			environment: environment()
		});

		await expect(coordinator.syncNow()).resolves.toBe('disabled');
		expect({
			pull: pull.mock.calls.length,
			push: push.mock.calls.length,
			bootstrap: bootstrap.mock.calls.length,
			backfill: backfill.mock.calls.length
		}).toEqual({
			pull: 0,
			push: 0,
			bootstrap: 0,
			backfill: 0
		});
	});

	test('stops an active cached capability at validUntil without content traffic', async () => {
		const database = await openDatabase();
		await seedPaidProfile(database);
		await database.billingCapabilities.update('household_paid', { validUntil: timestamp });
		const transport = noOpTransport();
		const requests = [
			vi.spyOn(transport, 'pull'),
			vi.spyOn(transport, 'push'),
			vi.spyOn(transport, 'bootstrap'),
			vi.spyOn(transport, 'backfill')
		];
		const coordinator = createUserSyncCoordinator({
			database,
			authSlotId,
			workosUserId: userId,
			transport,
			environment: environment(),
			now: () => new Date(timestamp)
		});

		await expect(coordinator.syncNow()).resolves.toBe('disabled');
		expect(requests.map(({ mock }) => mock.calls.length)).toEqual([0, 0, 0, 0]);
	});

	test('pulls, applies to Dexie, pushes immutable intent, then pulls through its D1 sequence', async () => {
		const database = await openDatabase();
		await seedPaidProfile(database);
		const row = userUnit();
		const mutationId = uuidv7();
		const originDeviceId = uuidv7();
		const aggregate = {
			...row,
			conflictClocks: { row: { mutationId, originDeviceId, occurredAt: timestamp } }
		};
		await database.unitAliases.put(aggregate);
		await database.outbox.put({
			mutationId,
			authSlotId,
			scopeKind: 'user',
			scopeId: userId,
			status: 'pending',
			occurredAt: timestamp,
			aggregateId: row.id,
			entityKind: 'unitAlias',
			conflictGroup: 'row',
			operation: 'upsert',
			originDeviceId,
			payload: {},
			nextAttemptAt: timestamp,
			attempts: 0
		});
		const calls: string[] = [];
		let committed: SyncChange | null = null;
		const transport: UserSyncTransport = {
			pull: async (_slot, request) => {
				calls.push(`pull:${request.after}`);
				return committed && request.after < 1
					? { ...emptyPull(1), changes: [committed] }
					: emptyPull(request.after);
			},
			push: async (_slot, request) => {
				calls.push('push');
				expect(request.mutations[0]).toMatchObject({
					mutationId,
					entityId: row.id,
					conflictGroups: ['row'],
					aggregate
				});
				committed = {
					sequence: 1,
					mutationId,
					originDeviceId,
					entityKind: 'unitAlias',
					entityId: row.id,
					conflictGroups: ['row'],
					operation: 'upsert',
					resultingRevision: 1,
					occurredAt: timestamp,
					receivedAt: timestamp,
					aggregate,
					tombstoneExpiresAt: null
				};
				return {
					protocolVersion: 1,
					receipts: [{ mutationId, status: 'accepted', sequence: 1, resultingRevision: 1 }],
					committedThrough: 1
				};
			},
			bootstrap: noOpTransport().bootstrap,
			backfill: noOpTransport().backfill
		};
		const coordinator = createUserSyncCoordinator({
			database,
			authSlotId,
			workosUserId: userId,
			transport,
			environment: environment()
		});

		await expect(coordinator.syncNow()).resolves.toBe('complete');
		expect(calls).toEqual(['pull:0', 'push', 'pull:0']);
		await expect(database.outbox.get(mutationId)).resolves.toMatchObject({
			status: 'acknowledged',
			acknowledgedSequence: 1
		});
		await expect(database.syncScopes.get(['user', userId])).resolves.toMatchObject({
			cursor: 1,
			state: 'idle'
		});
		await expect(database.unitAliases.get(row.id)).resolves.toEqual(aggregate);
	});

	test('reveals a masked authoritative aggregate when the pending mutation is rejected', async () => {
		const database = await openDatabase();
		await seedPaidProfile(database);
		const entityId = uuidv7();
		const mutationId = uuidv7();
		const originDeviceId = uuidv7();
		const local = userUnit({
			id: entityId,
			alias: 'local spoon',
			conflictClocks: { row: { mutationId, originDeviceId, occurredAt: timestamp } }
		});
		const remoteMutationId = uuidv7();
		const remote = userUnit({
			id: entityId,
			alias: 'remote spoon',
			revision: 2,
			conflictClocks: {
				row: { mutationId: remoteMutationId, originDeviceId: uuidv7(), occurredAt: timestamp }
			}
		});
		await database.unitAliases.put(local);
		await database.outbox.put({
			mutationId,
			authSlotId,
			scopeKind: 'user',
			scopeId: userId,
			status: 'pending',
			occurredAt: timestamp,
			aggregateId: entityId,
			entityKind: 'unitAlias',
			conflictGroup: 'row',
			operation: 'upsert',
			originDeviceId,
			payload: {},
			nextAttemptAt: timestamp,
			attempts: 0
		});
		const transport = noOpTransport();
		transport.pull = async (_slot, request) =>
			request.after === 0
				? {
						...emptyPull(1),
						changes: [
							{
								sequence: 1,
								mutationId: remoteMutationId,
								originDeviceId: remote.conflictClocks.row!.originDeviceId,
								entityKind: 'unitAlias',
								entityId,
								conflictGroups: ['row'],
								operation: 'upsert',
								resultingRevision: 2,
								occurredAt: timestamp,
								receivedAt: timestamp,
								aggregate: remote,
								tombstoneExpiresAt: null
							}
						]
					}
				: emptyPull(request.after);
		transport.push = async () => ({
			protocolVersion: 1,
			receipts: [
				{
					mutationId,
					status: 'rejected',
					sequence: null,
					resultingRevision: null,
					errorCode: 'historical_loser'
				}
			],
			committedThrough: 1
		});
		const coordinator = createUserSyncCoordinator({
			database,
			authSlotId,
			workosUserId: userId,
			transport,
			environment: environment()
		});

		await expect(coordinator.syncNow()).resolves.toBe('complete');
		await expect(database.outbox.get(mutationId)).resolves.toMatchObject({
			status: 'rejected',
			rejectionCode: 'historical_loser'
		});
		await expect(database.unitAliases.get(entityId)).resolves.toEqual(remote);
	});

	test('keeps a newer pending intent until every mutation masking the remote aggregate is rejected', async () => {
		const database = await openDatabase();
		const entityId = uuidv7();
		const firstMutationId = uuidv7();
		const secondMutationId = uuidv7();
		const originDeviceId = uuidv7();
		const local = userUnit({ id: entityId, alias: 'latest local spoon' });
		const remote = userUnit({ id: entityId, alias: 'remote spoon', revision: 2 });
		await database.unitAliases.put(local);
		await database.outbox.bulkPut(
			[firstMutationId, secondMutationId].map((mutationId) => ({
				mutationId,
				authSlotId,
				scopeKind: 'user' as const,
				scopeId: userId,
				status: 'pending' as const,
				occurredAt: timestamp,
				aggregateId: entityId,
				entityKind: 'unitAlias',
				conflictGroup: 'row',
				operation: 'upsert' as const,
				originDeviceId,
				payload: {},
				nextAttemptAt: timestamp,
				attempts: 0
			}))
		);
		await applyUserPullPage(database, userScope, {
			...emptyPull(1),
			changes: [
				{
					sequence: 1,
					mutationId: uuidv7(),
					originDeviceId: uuidv7(),
					entityKind: 'unitAlias',
					entityId,
					conflictGroups: ['row'],
					operation: 'upsert',
					resultingRevision: 2,
					occurredAt: timestamp,
					receivedAt: timestamp,
					aggregate: remote,
					tombstoneExpiresAt: null
				}
			]
		});

		const rejected = (mutationId: string) => ({
			mutationId,
			status: 'rejected' as const,
			sequence: null,
			resultingRevision: null,
			errorCode: 'historical_loser'
		});
		await applyUserMutationReceipts(database, userId, [rejected(secondMutationId)]);
		await expect(database.unitAliases.get(entityId)).resolves.toEqual(local);

		await applyUserMutationReceipts(database, userId, [rejected(firstMutationId)]);
		await expect(database.unitAliases.get(entityId)).resolves.toEqual(remote);
	});

	test('does not leave Dexie or its cursor half-applied when a remote aggregate is malformed', async () => {
		const database = await openDatabase();
		await seedPaidProfile(database);
		const transport = noOpTransport();
		transport.pull = async () => ({
			...emptyPull(4),
			changes: [
				{
					sequence: 4,
					mutationId: uuidv7(),
					originDeviceId: uuidv7(),
					entityKind: 'unitAlias',
					entityId: uuidv7(),
					conflictGroups: ['row'],
					operation: 'upsert',
					resultingRevision: 1,
					occurredAt: timestamp,
					receivedAt: timestamp,
					aggregate: { private: 'malformed' },
					tombstoneExpiresAt: null
				}
			]
		});
		const coordinator = createUserSyncCoordinator({
			database,
			authSlotId,
			workosUserId: userId,
			transport,
			environment: environment()
		});

		await expect(coordinator.syncNow()).rejects.toMatchObject({ _tag: 'LocalDecodeError' });
		await expect(database.syncScopes.get(['user', userId])).resolves.toMatchObject({
			cursor: null
		});
		await expect(
			database.unitAliases.where('submittedByUserId').equals(userId).count()
		).resolves.toBe(0);
	});

	test('bootstraps an expired cursor and applies authoritative deletion instructions', async () => {
		const database = await openDatabase();
		await seedPaidProfile(database);
		const row = userUnit();
		await database.unitAliases.put(row);
		await database.outbox.put({
			mutationId: uuidv7(),
			authSlotId,
			scopeKind: 'user',
			scopeId: userId,
			status: 'acknowledged',
			occurredAt: timestamp,
			aggregateId: row.id,
			entityKind: 'unitAlias',
			conflictGroup: 'row',
			operation: 'upsert',
			originDeviceId: uuidv7(),
			payload: {},
			nextAttemptAt: timestamp,
			attempts: 0
		});
		const transport = noOpTransport();
		transport.pull = vi.fn(async (_slot, request) => {
			if (request.after === 0)
				throw new SyncBootstrapRequired({
					code: 'cursor_expired',
					message: 'expired',
					retainedFloor: 3,
					bootstrapGeneration: 2
				});
			return {
				...emptyPull(request.after),
				retainedFloor: 3,
				bootstrapGeneration: 2
			};
		});
		transport.bootstrap = vi.fn(
			async (_slot, request: BootstrapRequest): Promise<BootstrapResponse> => {
				expect(request.manifest).toContainEqual(
					expect.objectContaining({ entityId: row.id, previousServerAck: true })
				);
				return {
					protocolVersion: 1,
					aggregates: [],
					instructions: [
						{ entityKind: 'unitAlias', entityId: row.id, action: 'delete_acknowledged_absence' }
					],
					throughSequence: 3,
					retainedFloor: 3,
					bootstrapGeneration: 2,
					hasMore: false,
					nextEntityKey: null
				};
			}
		);
		const coordinator = createUserSyncCoordinator({
			database,
			authSlotId,
			workosUserId: userId,
			transport,
			environment: environment()
		});

		await expect(coordinator.syncNow()).resolves.toBe('complete');
		await expect(database.unitAliases.get(row.id)).resolves.toBeUndefined();
		await expect(database.syncScopes.get(['user', userId])).resolves.toMatchObject({
			cursor: 3,
			bootstrapGeneration: 2
		});
	});

	test.each([
		[new SyncUnauthenticated({ code: 'expired', message: 'expired' }), 'reauthRequired'],
		[new SyncCapabilityDenied({ code: 'lapsed', message: 'lapsed' }), 'blocked']
	] as const)('stops on terminal auth/capability failures', async (failure, state) => {
		const database = await openDatabase();
		await seedPaidProfile(database);
		const transport = noOpTransport();
		transport.pull = async () => {
			throw failure;
		};
		const coordinator = createUserSyncCoordinator({
			database,
			authSlotId,
			workosUserId: userId,
			transport,
			environment: environment()
		});
		await expect(coordinator.syncNow()).resolves.toBe(state);
		await expect(coordinator.syncNow()).resolves.toBe(state);
		if (state === 'reauthRequired') {
			await expect(database.authSlots.get(authSlotId)).resolves.toMatchObject({
				sessionState: 'reauthRequired'
			});
		}
	});

	test('does not call transport while offline', async () => {
		const database = await openDatabase();
		await seedPaidProfile(database);
		const transport = noOpTransport();
		const pull = vi.spyOn(transport, 'pull');
		const coordinator = createUserSyncCoordinator({
			database,
			authSlotId,
			workosUserId: userId,
			transport,
			environment: environment({ online: false })
		});
		await expect(coordinator.syncNow()).resolves.toBe('offline');
		expect(pull).not.toHaveBeenCalled();
	});

	test('requeues an interrupted immutable mutation with bounded exponential retry metadata', async () => {
		const database = await openDatabase();
		await seedPaidProfile(database);
		const row = userUnit();
		const mutationId = uuidv7();
		const originDeviceId = uuidv7();
		await database.unitAliases.put({
			...row,
			conflictClocks: { row: { mutationId, originDeviceId, occurredAt: timestamp } }
		});
		await database.outbox.put({
			mutationId,
			authSlotId,
			scopeKind: 'user',
			scopeId: userId,
			status: 'pending',
			occurredAt: timestamp,
			aggregateId: row.id,
			entityKind: 'unitAlias',
			conflictGroup: 'row',
			operation: 'upsert',
			originDeviceId,
			payload: {},
			nextAttemptAt: timestamp,
			attempts: 0
		});
		const transport = noOpTransport();
		transport.push = async () => {
			throw new SyncTransportError({
				code: 'network_unavailable',
				message: 'offline',
				retryable: true
			});
		};
		const coordinator = createUserSyncCoordinator({
			database,
			authSlotId,
			workosUserId: userId,
			transport,
			environment: environment(),
			now: () => new Date(timestamp)
		});

		await expect(coordinator.syncNow()).rejects.toMatchObject({ _tag: 'SyncTransportError' });
		await expect(database.outbox.get(mutationId)).resolves.toMatchObject({
			mutationId,
			status: 'pending',
			attempts: 1,
			nextAttemptAt: '2026-08-21T12:00:02.000Z'
		});
	});

	test('renews only the owning tab lease and excludes a competing coordinator', async () => {
		const database = await openDatabase();
		const acquired = await acquireSyncLease(database, {
			scopeKind: 'user',
			scopeId: userId,
			owner: 'tab-a',
			ttlMilliseconds: 1_000,
			now: new Date(timestamp)
		});
		expect(acquired).not.toBeNull();
		await expect(
			renewSyncLease(database, {
				scopeKind: 'user',
				scopeId: userId,
				owner: 'tab-a',
				ttlMilliseconds: 5_000,
				now: new Date(timestamp)
			})
		).resolves.toMatchObject({ owner: 'tab-a', expiresAt: '2026-08-21T12:00:05.000Z' });
		await expect(
			renewSyncLease(database, {
				scopeKind: 'user',
				scopeId: userId,
				owner: 'tab-b',
				ttlMilliseconds: 5_000,
				now: new Date(timestamp)
			})
		).resolves.toBeNull();
	});

	test('uploads historical snapshots in a bounded, slow, checkpointed batch', async () => {
		const database = await openDatabase();
		await seedPaidProfile(database);
		await database.unitAliases.bulkPut(
			Array.from({ length: 30 }, (_, index) =>
				userUnit({
					id: uuidv7(),
					alias: `spoon ${String(index).padStart(2, '0')}`
				})
			)
		);
		let backfillRequest: BackfillRequest | null = null;
		const transport = noOpTransport();
		transport.backfill = async (_slot, request) => {
			backfillRequest = request;
			return {
				protocolVersion: 1,
				receipts: request.mutations.map((mutation, index) => ({
					mutationId: mutation.mutationId,
					status: 'accepted' as const,
					sequence: index + 1,
					resultingRevision: 1
				})),
				committedThrough: request.mutations.length,
				checkpoint: {
					...request.checkpoint,
					processedCount: request.mutations.length,
					lastAggregateId: request.mutations.at(-1)?.entityId ?? null
				}
			};
		};
		transport.pull = async (_slot, request) => emptyPull(request.after);
		const coordinator = createUserSyncCoordinator({
			database,
			authSlotId,
			workosUserId: userId,
			transport,
			environment: environment({ saveData: false }),
			now: () => new Date(timestamp)
		});

		await expect(coordinator.syncNow()).resolves.toBe('complete');
		expect(backfillRequest).not.toBeNull();
		expect(backfillRequest!.mutations.length).toBeLessThanOrEqual(25);
		expect(
			new TextEncoder().encode(JSON.stringify(backfillRequest)).byteLength
		).toBeLessThanOrEqual(256 * 1024);
		expect(backfillRequest!.mutations.every(({ occurredAt }) => occurredAt === timestamp)).toBe(
			true
		);
		const calls = vi.spyOn(transport, 'backfill');
		await coordinator.syncNow();
		expect(calls).not.toHaveBeenCalled();
	});

	test('persists an oversized backfill result and uploads the later record', async () => {
		const database = await openDatabase();
		await seedPaidProfile(database);
		const [oversizedId, laterId] = [uuidv7(), uuidv7()].toSorted();
		await database.unitAliases.bulkPut([
			userUnit({
				id: oversizedId,
				alias: 'x'.repeat(BACKFILL_SINGLE_RECORD_MAX_BYTES + 1_024)
			}),
			userUnit({ id: laterId, alias: 'later spoon' })
		]);
		const transport = noOpTransport();
		const backfill = vi.fn<UserSyncTransport['backfill']>(async (_slot, request) => ({
			protocolVersion: 1,
			receipts: request.mutations.map((mutation) => ({
				mutationId: mutation.mutationId,
				status: 'accepted' as const,
				sequence: 1,
				resultingRevision: 1
			})),
			committedThrough: 1,
			checkpoint: request.checkpoint
		}));
		transport.backfill = backfill;
		const coordinator = createUserSyncCoordinator({
			database,
			authSlotId,
			workosUserId: userId,
			transport,
			environment: environment({ saveData: false }),
			now: () => new Date(timestamp)
		});

		await expect(coordinator.syncNow()).resolves.toBe('complete');
		expect(backfill).toHaveBeenCalledTimes(1);
		expect(backfill.mock.calls[0]?.[1].mutations.map(({ entityId }) => entityId)).toEqual([
			laterId
		]);
		expect(
			(await database.outbox.toArray()).find(({ aggregateId }) => aggregateId === oversizedId)
		).toMatchObject({
			status: 'rejected',
			rejectionCode: 'backfill_payload_too_large',
			backfill: true
		});
		await expect(
			database.backfillCheckpoints.get(['user', userId, 'unitAlias'])
		).resolves.toMatchObject({ lastAggregateId: laterId, processedCount: 2 });
	});
});

describe('server ordering and bootstrap rules', () => {
	test('prevalidates every user mutation before the repository writes the first one', async () => {
		const commit = vi.fn();
		const repository = {
			readScopeState: async () => ({ retainedFloor: 0, latestSequence: 0, bootstrapGeneration: 1 }),
			pull: vi.fn(),
			bootstrap: vi.fn(),
			commit,
			prune: vi.fn()
		} satisfies UserSyncRepository;
		const validAggregate = userUnit();
		const validMutation = {
			schemaVersion: 1 as const,
			mutationId: uuidv7(),
			originDeviceId: uuidv7(),
			entityKind: 'unitAlias' as const,
			entityId: validAggregate.id,
			conflictGroups: ['row'] as [string, ...string[]],
			operation: 'upsert' as const,
			occurredAt: timestamp,
			aggregate: validAggregate
		};
		const request = {
			protocolVersion: 1,
			deviceId: uuidv7(),
			audience: { kind: 'user', id: userId },
			baseCursor: null,
			mutations: [
				validMutation,
				{ ...validMutation, mutationId: uuidv7(), entityId: uuidv7(), aggregate: { bad: true } }
			]
		} as unknown as PushRequest;

		await expect(pushUserSync(repository, userId, request)).rejects.toMatchObject({
			_tag: 'SyncMalformedRequest'
		});
		expect(commit).not.toHaveBeenCalled();
	});

	test.each([
		[
			'unknown conflict group',
			(mutation: PushRequest['mutations'][number]) => ({
				...mutation,
				conflictGroups: ['surprise'] as [string, ...string[]]
			})
		],
		[
			'operation/deletion mismatch',
			(mutation: PushRequest['mutations'][number]) => ({
				...mutation,
				operation: 'delete' as const
			})
		]
	])('rejects an %s before the first user repository write', async (_label, invalidate) => {
		const commit = vi.fn();
		const repository = {
			readScopeState: async () => ({ retainedFloor: 0, latestSequence: 0, bootstrapGeneration: 1 }),
			pull: vi.fn(),
			bootstrap: vi.fn(),
			commit,
			prune: vi.fn()
		} satisfies UserSyncRepository;
		const aggregate = userUnit();
		const mutation: PushRequest['mutations'][number] = {
			schemaVersion: 1,
			mutationId: uuidv7(),
			originDeviceId: uuidv7(),
			entityKind: 'unitAlias',
			entityId: aggregate.id,
			conflictGroups: ['row'],
			operation: 'upsert',
			occurredAt: timestamp,
			aggregate
		};

		await expect(
			pushUserSync(repository, userId, {
				protocolVersion: 1,
				deviceId: uuidv7(),
				audience: { kind: 'user', id: userId },
				baseCursor: null,
				mutations: [mutation, invalidate({ ...mutation, mutationId: uuidv7() })]
			})
		).rejects.toMatchObject({ _tag: 'SyncMalformedRequest' });
		expect(commit).not.toHaveBeenCalled();
	});

	test.each([
		{ occurredAt: '2026-08-21T08:59:59.999Z', thresholdMinutes: 180, wins: false },
		{ occurredAt: '2026-08-21T09:00:00.000Z', thresholdMinutes: 180, wins: true },
		{ occurredAt: '2026-08-21T10:59:59.999Z', thresholdMinutes: 60, wins: false },
		{ occurredAt: '2026-07-21T12:00:00.000Z', thresholdMinutes: 180, wins: false }
	])(
		'an older backfilled edit at $occurredAt wins only within a $thresholdMinutes-minute threshold',
		({ occurredAt, thresholdMinutes, wins }) => {
			const current = { occurredAt: timestamp, originDeviceId: uuidv7(), mutationId: uuidv7() };
			expect(
				incomingWinsHistoricalConflict(
					current,
					{ ...current, occurredAt, mutationId: uuidv7() },
					thresholdMinutes
				)
			).toBe(wins);
		}
	);

	test('requires bootstrap below the retained D1 floor and distinguishes acknowledged absence', async () => {
		const repository = {
			readScopeState: async () => ({ retainedFloor: 5, latestSequence: 8, bootstrapGeneration: 3 }),
			pull: async () => ({
				retainedFloor: 5,
				latestSequence: 8,
				bootstrapGeneration: 3,
				changes: [],
				throughSequence: 4,
				hasMore: false
			}),
			bootstrap: async () => ({
				retainedFloor: 5,
				latestSequence: 8,
				bootstrapGeneration: 3,
				aggregates: [],
				authoritativeIds: new Set<string>(),
				nextEntityKey: null
			}),
			commit: vi.fn(),
			prune: vi.fn()
		} satisfies UserSyncRepository;
		const pullRequest: PullRequest = {
			protocolVersion: 1,
			deviceId: uuidv7(),
			audience: { kind: 'user', id: userId },
			after: 4,
			limit: 100
		};
		await expect(pullUserSync(repository, userId, pullRequest)).rejects.toMatchObject({
			_tag: 'SyncBootstrapRequired',
			retainedFloor: 5,
			bootstrapGeneration: 3
		});

		const missing = uuidv7();
		const neverAcked = uuidv7();
		const instructions = reconciliationInstructions(
			[
				{
					entityKind: 'recipe',
					entityId: missing,
					revision: 1,
					updatedAt: timestamp,
					previousServerAck: true
				},
				{
					entityKind: 'recipe',
					entityId: neverAcked,
					revision: 1,
					updatedAt: timestamp,
					previousServerAck: false
				}
			],
			new Set()
		);
		expect(instructions).toEqual([
			{ entityKind: 'recipe', entityId: missing, action: 'delete_acknowledged_absence' },
			{ entityKind: 'recipe', entityId: neverAcked, action: 'keep_for_backfill' }
		]);
		expect(syncEntityKey('recipe', missing)).not.toBe(syncEntityKey('recipe', neverAcked));
	});

	test('rejects a user audience that does not match the authenticated WorkOS subject', async () => {
		const repository = {
			readScopeState: vi.fn(),
			pull: vi.fn(),
			bootstrap: vi.fn(),
			commit: vi.fn(),
			prune: vi.fn()
		} as unknown as UserSyncRepository;
		const request: BootstrapRequest = {
			protocolVersion: 1,
			deviceId: uuidv7(),
			audience: { kind: 'user', id: 'user_bob' },
			manifest: [],
			afterEntityKey: null,
			limit: 100
		};
		await expect(bootstrapUserSync(repository, userId, request)).rejects.toMatchObject({
			_tag: 'SyncIdentityMismatch'
		});
	});
});

const deviceIdOf = async (database: MaalDatabase): Promise<string> =>
	String((await database.meta.get('deviceId'))!.value);

const unitDraft = (id: string, label = 'cup') => ({
	id,
	status: 'in_review' as const,
	source: 'community' as const,
	submittedByUserId: userId,
	householdId: null,
	correctsId: null,
	unitId: 'grams',
	baseUnitId: 'grams',
	alias: label,
	pluralAlias: null,
	locale: 'en-NL',
	sourceDomain: null,
	defaultForLocale: false
});

const acceptingRepository = (): UserSyncRepository => {
	let sequence = 0;
	return {
		readScopeState: async () => ({
			retainedFloor: 0,
			latestSequence: sequence,
			bootstrapGeneration: 1
		}),
		pull: vi.fn(),
		bootstrap: vi.fn(),
		commit: async ({ mutation }) => ({
			mutationId: mutation.mutationId,
			status: 'accepted',
			sequence: ++sequence,
			resultingRevision: 1
		}),
		prune: vi.fn()
	};
};

const refused = (code: string): SyncTransportError =>
	new SyncTransportError({ code, message: 'The sync request was rejected.', retryable: false });

/** Runs the real server push validation, and fails like the fetch transport does on a 400. */
const validatingTransport = (pushes: PushRequest[] = []): UserSyncTransport => {
	const repository = acceptingRepository();
	return {
		...noOpTransport(),
		push: async (_slot, request) => {
			pushes.push(request);
			try {
				return await pushUserSync(repository, userId, request);
			} catch (error) {
				throw refused((error as { code?: string }).code ?? 'unknown');
			}
		}
	};
};

const outboxRowFor = async (database: MaalDatabase, aggregateId: string) =>
	(await database.outbox.where('aggregateId').equals(aggregateId).toArray())[0]!;

describe('user outbox recovery', () => {
	test('bounds hydration without splitting folded intent or changing occurrence order', async () => {
		const originDeviceId = uuidv7();
		const rows: OutboxRecord[] = Array.from({ length: 104 }, (_, index) => ({
			mutationId: uuidv7(),
			authSlotId,
			scopeKind: 'user',
			scopeId: userId,
			status: 'pending',
			occurredAt: new Date(Date.parse(timestamp) + index * 1000).toISOString() as `${string}Z`,
			aggregateId: index >= 1 && index <= 3 ? `other-${index}` : 'folded',
			entityKind: 'unitAlias',
			conflictGroup: 'row',
			operation: 'upsert',
			originDeviceId,
			payload: null,
			nextAttemptAt: timestamp,
			attempts: 0
		}));
		const load = vi.fn(async (row: OutboxRecord) => ({
			aggregate: {
				deletedAt: null,
				conflictClocks: {
					row: { mutationId: row.mutationId, originDeviceId, occurredAt: row.occurredAt }
				}
			},
			deletionGroup: 'row'
		}));
		const cache = new Map<string, OutboxAggregate>();
		const batch = await coalesceOutbox(rows, load, cache, 2);
		expect(batch.map(({ host }) => host)).toEqual([rows[1], rows[2]]);
		expect(load.mock.calls.map(([row]) => row.aggregateId)).toEqual([
			'folded',
			'other-1',
			'other-2'
		]);
		const folded = rows.filter(({ aggregateId }) => aggregateId === 'folded');
		const [planned] = await coalesceOutbox(folded, load, cache, 1);
		expect(planned?.host).toEqual(folded.at(-1));
		expect(planned?.folded).toEqual(folded.slice(0, -1));
		expect(load).toHaveBeenCalledTimes(3);

		// Interleaved superseded rows need a lookahead, but the next batch must reuse those reads.
		const initial = Array.from({ length: 120 }, (_, index) => ({
			...rows[0]!,
			mutationId: uuidv7(),
			aggregateId: `aggregate-${index}`,
			occurredAt: new Date(Date.parse(timestamp) + index * 1000).toISOString() as `${string}Z`
		}));
		const latest = initial.map((row, index) => ({
			...row,
			mutationId: uuidv7(),
			occurredAt: new Date(
				Date.parse(timestamp) + (120 + index) * 1000
			).toISOString() as `${string}Z`
		}));
		let remaining = [...initial, ...latest];
		load.mockClear();
		const sent: OutboxRecord[] = [];
		while (remaining.length > 0) {
			const planned = await coalesceOutbox(remaining, load, cache);
			sent.push(...planned.map(({ host }) => host));
			const covered = new Set(coveredRows(planned).map(({ mutationId }) => mutationId));
			remaining = remaining.filter(({ mutationId }) => !covered.has(mutationId));
		}
		expect(sent).toEqual(latest);
		expect(load).toHaveBeenCalledTimes(120);
		const newer = { ...latest[0]!, mutationId: uuidv7() };
		expect((await coalesceOutbox([newer], load, cache))[0]?.host).toEqual(newer);
		expect(load).toHaveBeenCalledTimes(121);
	});

	test('keeps a pending local hard delete when a pull brings the record back', async () => {
		const database = await openDatabase();
		const originDeviceId = await deviceIdOf(database);
		const remote = userUnit({ revision: 4, alias: 'remote spoon' });
		const mutationId = uuidv7();
		// A hard delete removes the record and leaves only its pending outbox intent.
		await database.outbox.add({
			mutationId,
			authSlotId,
			scopeKind: 'user',
			scopeId: userId,
			status: 'pending',
			occurredAt: timestamp,
			aggregateId: remote.id,
			entityKind: 'unitAlias',
			conflictGroup: 'row',
			operation: 'delete',
			originDeviceId,
			payload: null,
			nextAttemptAt: timestamp,
			attempts: 0,
			backfillConflictGroups: ['row'],
			snapshot: { ...remote, deletedAt: timestamp }
		});

		await applyUserPullPage(database, userScope, {
			...emptyPull(1),
			changes: [
				{
					sequence: 1,
					mutationId: uuidv7(),
					originDeviceId: uuidv7(),
					entityKind: 'unitAlias',
					entityId: remote.id,
					conflictGroups: ['row'],
					operation: 'upsert',
					resultingRevision: 4,
					occurredAt: timestamp,
					receivedAt: timestamp,
					aggregate: remote,
					tombstoneExpiresAt: null
				}
			]
		});

		expect(await database.unitAliases.get(remote.id)).toBeUndefined();
		expect(await database.outbox.get(mutationId)).toMatchObject({
			status: 'pending',
			authoritativeSnapshot: remote
		});
	});

	test('pushes an edit followed by a delete as the delete and keeps only the newest acknowledgement', async () => {
		const database = await openDatabase();
		await seedPaidProfile(database);
		const context = { database, authSlotId, originDeviceId: await deviceIdOf(database) };
		const id = uuidv7();
		await upsertTaxonomyRecord(
			{ ...context, occurredAt: '2026-08-21T11:00:00.000Z' },
			'unitAlias',
			unitDraft(id)
		);
		await deleteTaxonomyRecord(
			{ ...context, occurredAt: '2026-08-21T11:01:00.000Z' },
			'unitAlias',
			id
		);
		const pushes: PushRequest[] = [];
		const coordinator = createUserSyncCoordinator({
			database,
			authSlotId,
			workosUserId: userId,
			transport: validatingTransport(pushes),
			environment: environment()
		});

		await expect(coordinator.syncNow()).resolves.toBe('complete');

		expect(pushes.flatMap(({ mutations }) => mutations.map(({ operation }) => operation))).toEqual([
			'delete'
		]);
		const rows = await database.outbox.toArray();
		expect(rows).toHaveLength(1);
		expect(rows[0]).toMatchObject({ operation: 'delete', status: 'acknowledged', payload: null });
	});

	test('rejects only the mutation the server refuses, shows its code, and commits the rest', async () => {
		const database = await openDatabase();
		await seedPaidProfile(database);
		const context = { database, authSlotId, originDeviceId: await deviceIdOf(database) };
		const [badId, goodId] = [uuidv7(), uuidv7()];
		await upsertTaxonomyRecord(
			{ ...context, occurredAt: timestamp },
			'unitAlias',
			unitDraft(badId, 'bad')
		);
		await upsertTaxonomyRecord(
			{ ...context, occurredAt: timestamp },
			'unitAlias',
			unitDraft(goodId, 'good')
		);
		const accepting = validatingTransport();
		let pushes = 0;
		const coordinator = createUserSyncCoordinator({
			database,
			authSlotId,
			workosUserId: userId,
			transport: {
				...accepting,
				push: async (slot, request) => {
					pushes += 1;
					if (request.mutations.some(({ entityId }) => entityId === badId)) {
						throw refused('invalid_complete_aggregate');
					}
					return accepting.push(slot, request);
				}
			},
			environment: environment()
		});

		await expect(coordinator.syncNow()).resolves.toBe('complete');

		expect(await outboxRowFor(database, badId)).toMatchObject({
			status: 'rejected',
			rejectionCode: 'invalid_complete_aggregate'
		});
		expect(await outboxRowFor(database, goodId)).toMatchObject({ status: 'acknowledged' });
		expect((await database.syncScopes.get(['user', userId]))?.lastErrorCode).toBe(
			'invalid_complete_aggregate'
		);
		const sent = pushes;
		await expect(coordinator.syncNow()).resolves.toBe('complete');
		expect(pushes).toBe(sent);
	});

	test('keeps rows pending when the server refuses the request itself', async () => {
		const database = await openDatabase();
		await seedPaidProfile(database);
		const context = { database, authSlotId, originDeviceId: await deviceIdOf(database) };
		await upsertTaxonomyRecord(
			{ ...context, occurredAt: timestamp },
			'unitAlias',
			unitDraft(uuidv7())
		);
		await upsertTaxonomyRecord(
			{ ...context, occurredAt: timestamp },
			'unitAlias',
			unitDraft(uuidv7(), 'mug')
		);
		const push = vi.fn(async () => {
			throw refused('contract_mismatch');
		});
		const coordinator = createUserSyncCoordinator({
			database,
			authSlotId,
			workosUserId: userId,
			transport: { ...noOpTransport(), push },
			environment: environment()
		});

		await expect(coordinator.syncNow()).rejects.toMatchObject({ code: 'contract_mismatch' });

		expect(push).toHaveBeenCalledTimes(1);
		expect((await database.outbox.toArray()).map(({ status }) => status)).toEqual([
			'pending',
			'pending'
		]);
	});

	test('drains a backlog larger than one push batch in a single run', async () => {
		const database = await openDatabase();
		const context = { database, authSlotId, originDeviceId: await deviceIdOf(database) };
		for (let index = 0; index < 120; index += 1) {
			await upsertTaxonomyRecord(
				{ ...context, occurredAt: timestamp },
				'unitAlias',
				unitDraft(uuidv7(), `unit ${index}`)
			);
		}
		await seedPaidProfile(database);
		const pushes: PushRequest[] = [];
		const table = vi.spyOn(database, 'table');
		const coordinator = createUserSyncCoordinator({
			database,
			authSlotId,
			workosUserId: userId,
			transport: validatingTransport(pushes),
			environment: environment()
		});

		await expect(coordinator.syncNow()).resolves.toBe('complete');

		expect(pushes.map(({ mutations }) => mutations.length)).toEqual([50, 50, 20]);
		expect(table.mock.calls.filter(([store]) => store === 'unitAliases')).toHaveLength(120);
		expect(
			await database.outbox
				.where('[scopeKind+scopeId+status]')
				.equals(['user', userId, 'pending'])
				.count()
		).toBe(0);
	});

	test('reads the outbox only through its indexes during a sync run', async () => {
		const database = await openDatabase();
		await seedPaidProfile(database);
		const context = { database, authSlotId, originDeviceId: await deviceIdOf(database) };
		await upsertTaxonomyRecord(
			{ ...context, occurredAt: timestamp },
			'unitAlias',
			unitDraft(uuidv7())
		);
		const scan = vi.spyOn(database.outbox, 'toArray');
		const coordinator = createUserSyncCoordinator({
			database,
			authSlotId,
			workosUserId: userId,
			transport: validatingTransport(),
			environment: environment()
		});

		await expect(coordinator.syncNow()).resolves.toBe('complete');

		expect(scan).not.toHaveBeenCalled();
	});
});

describe('user sync scheduling', () => {
	test.each(['mutation', 'capability', 'online', 'visible'] as const)(
		'lets a %s notification preempt the foreground poll',
		async (trigger) => {
			vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
			const database = await openDatabase();
			await seedPaidProfile(database);
			const transport = noOpTransport();
			const pull = vi.spyOn(transport, 'pull');
			const listeners = new Map<string, () => void>();
			const coordinator = createUserSyncCoordinator({
				database,
				authSlotId,
				workosUserId: userId,
				transport,
				environment: {
					...environment(),
					on: (event, listener) => {
						listeners.set(event, listener);
						return () => listeners.delete(event);
					}
				}
			});
			coordinator.start();
			try {
				const waitForPulls = (count: number) =>
					vi.waitFor(async () => {
						expect(pull).toHaveBeenCalledTimes(count);
						expect((await database.syncScopes.get(['user', userId]))?.leaseOwner).toBeNull();
					});
				await vi.advanceTimersByTimeAsync(0);
				await waitForPulls(1);
				if (trigger === 'mutation') coordinator.notifyLocalMutation();
				else if (trigger === 'capability') coordinator.resumeAfterCapabilityRefresh();
				else listeners.get(trigger)!();
				await vi.advanceTimersByTimeAsync(trigger === 'mutation' ? 250 : 0);
				await waitForPulls(2);
				await vi.advanceTimersByTimeAsync(FOREGROUND_PULL_INTERVAL_MS);
				await waitForPulls(3);
			} finally {
				coordinator.stop();
			}
		}
	);

	test('pulls again while paid and foregrounded, but a free profile never polls', async () => {
		vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
		vi.setSystemTime(new Date(timestamp));
		const paid = await openDatabase();
		await seedPaidProfile(paid);
		const free = await openDatabase();
		const pulls = { paid: 0, free: 0 };
		const counting = (key: keyof typeof pulls): UserSyncTransport => ({
			...noOpTransport(),
			pull: async (_slot, request) => {
				pulls[key] += 1;
				return emptyPull(request.after);
			}
		});
		const coordinators = [
			createUserSyncCoordinator({
				database: paid,
				authSlotId,
				workosUserId: userId,
				transport: counting('paid'),
				environment: environment()
			}),
			createUserSyncCoordinator({
				database: free,
				authSlotId,
				workosUserId: userId,
				transport: counting('free'),
				environment: environment()
			})
		];
		for (const coordinator of coordinators) coordinator.start();
		try {
			await vi.advanceTimersByTimeAsync(0);
			await vi.waitFor(() => expect(pulls.paid).toBe(1));
			// The scope becomes idle before the run releases its lease.
			await vi.waitFor(async () => {
				expect(await paid.syncScopes.get(['user', userId])).toMatchObject({
					state: 'idle',
					leaseOwner: null
				});
			});
			await vi.advanceTimersByTimeAsync(FOREGROUND_PULL_INTERVAL_MS);
			await vi.waitFor(() => expect(pulls.paid).toBe(2));
			await vi.advanceTimersByTimeAsync(FOREGROUND_PULL_INTERVAL_MS * 3);
			expect(pulls.free).toBe(0);
		} finally {
			for (const coordinator of coordinators) coordinator.stop();
		}
	});

	test('someone who may only read their household keeps syncing after a refused upload', async () => {
		const database = await openDatabase();
		await seedPaidProfile(database);
		await database.memberships.update('membership_alice', { permissions: ['meals:read'] });
		const row = userUnit();
		await database.unitAliases.put(row);
		await database.outbox.put({
			mutationId: uuidv7(),
			authSlotId,
			scopeKind: 'user',
			scopeId: userId,
			status: 'pending',
			occurredAt: timestamp,
			aggregateId: row.id,
			entityKind: 'unitAlias',
			conflictGroup: 'row',
			operation: 'upsert',
			originDeviceId: uuidv7(),
			payload: {},
			nextAttemptAt: timestamp,
			attempts: 0
		});
		let refusing = true;
		let clock = Date.parse(timestamp);
		const transport: UserSyncTransport = {
			...noOpTransport(),
			push: async (_slot, { mutations }) => {
				if (refusing) {
					throw new SyncPermissionDenied({ code: 'recipes_permission_required', message: 'no' });
				}
				return {
					protocolVersion: 1,
					receipts: mutations.map(({ mutationId }) => ({
						mutationId,
						status: 'accepted' as const,
						sequence: 1,
						resultingRevision: 1
					})),
					committedThrough: 1
				};
			}
		};
		const pull = vi.spyOn(transport, 'pull');
		const coordinator = createUserSyncCoordinator({
			database,
			authSlotId,
			workosUserId: userId,
			transport,
			environment: environment(),
			now: () => new Date(clock)
		});

		await expect(coordinator.syncNow()).rejects.toMatchObject({ _tag: 'SyncPermissionDenied' });
		// Nothing about the plan or the membership changed. Their other devices still reach this one.
		clock += 60_000;
		await expect(coordinator.syncNow()).rejects.toMatchObject({ _tag: 'SyncPermissionDenied' });
		expect(pull).toHaveBeenCalledTimes(2);

		refusing = false;
		clock += 60_000;
		await expect(coordinator.syncNow()).resolves.toBe('complete');
		const statuses = (await database.outbox.toArray()).map(({ status }) => status);
		expect(statuses).toEqual(['acknowledged']);
	});

	test('resumes after a plan denial clears, and leaves other households alone', async () => {
		vi.stubGlobal('navigator', { onLine: true });
		const database = await openDatabase();
		await seedPaidProfile(database);
		const otherHousehold = {
			...(await database.billingCapabilities.get('household_paid'))!,
			householdId: 'household_other',
			subscriberUserId: 'user_bob'
		};
		await database.billingCapabilities.put(otherHousehold);
		let pulls = 0;
		const transport: UserSyncTransport = {
			...noOpTransport(),
			pull: async (_slot, request) => {
				pulls += 1;
				if (pulls === 1) {
					throw new SyncCapabilityDenied({ code: 'maal_plan_required', message: 'lapsed' });
				}
				return emptyPull(request.after);
			}
		};
		const manager = startDeviceSync(database, transport);
		try {
			await vi.waitFor(async () =>
				expect((await database.syncScopes.get(['user', userId]))?.state).toBe('blocked')
			);
			expect((await database.billingCapabilities.get('household_paid'))?.stale).toBe(true);
			expect((await database.billingCapabilities.get('household_other'))?.stale).toBe(false);
			// The stale write itself must not retry the denied request.
			await new Promise((resolve) => setTimeout(resolve, 300));
			expect(pulls).toBe(1);

			// A plan refresh writes a fresh, enabled capability.
			await database.billingCapabilities.update('household_paid', {
				stale: false,
				validUntil: '2026-10-21T12:00:00.000Z'
			});

			await vi.waitFor(() => expect(pulls).toBe(2), { timeout: 2_000 });
		} finally {
			manager.stop();
			vi.unstubAllGlobals();
		}
	});
});

/** A server change carrying a complete unit entry, as pull and bootstrap return it. */
const unitChange = (unit: UnitAlias, sequence: number): SyncChange => {
	const mutationId = uuidv7();
	return {
		sequence,
		mutationId,
		originDeviceId: uuidv7(),
		entityKind: 'unitAlias',
		entityId: unit.id,
		conflictGroups: ['row'],
		operation: 'upsert',
		resultingRevision: sequence,
		occurredAt: timestamp,
		receivedAt: timestamp,
		aggregate: {
			...unit,
			revision: sequence,
			conflictClocks: { row: { occurredAt: timestamp, originDeviceId: uuidv7(), mutationId } }
		},
		tombstoneExpiresAt: null
	};
};

const backfilledIds = (requests: readonly BackfillRequest[]): string[] =>
	requests.flatMap(({ mutations }) => mutations.map(({ entityId }) => entityId));

/** A backfill endpoint that records each request and commits nothing. */
const recordingBackfill =
	(requests: BackfillRequest[]): UserSyncTransport['backfill'] =>
	async (_slot, request) => {
		requests.push(request);
		return {
			protocolVersion: 1,
			receipts: [],
			committedThrough: 0,
			checkpoint: request.checkpoint
		};
	};

describe('bootstrap reconciliation', () => {
	test('backfills only records the server has never acknowledged', async () => {
		const database = await openDatabase();
		await seedPaidProfile(database);
		const [pulled, pushed, localOnly] = ['pulled', 'pushed', 'local'].map((alias) =>
			userUnit({ alias })
		) as [UnitAlias, UnitAlias, UnitAlias];
		await applyUserPullPage(database, userScope, {
			...emptyPull(1),
			changes: [unitChange(pulled, 1)]
		});
		const context = { database, authSlotId, originDeviceId: await deviceIdOf(database) };
		await upsertTaxonomyRecord(
			{ ...context, occurredAt: timestamp },
			'unitAlias',
			unitDraft(pushed.id)
		);
		// Imported or pre-outbox data: present locally, with no outbox history at all.
		await database.unitAliases.put(localOnly);
		const backfills: BackfillRequest[] = [];
		const coordinator = createUserSyncCoordinator({
			database,
			authSlotId,
			workosUserId: userId,
			transport: {
				...validatingTransport(),
				pull: async (_slot, request) => emptyPull(Math.max(1, request.after)),
				backfill: recordingBackfill(backfills)
			},
			environment: environment({ saveData: false })
		});

		await expect(coordinator.syncNow()).resolves.toBe('complete');

		expect(backfilledIds(backfills)).toEqual([localOnly.id]);
	});

	test('syncs everything else around damaged records, and leaves those as they are', async () => {
		const database = await openDatabase();
		await seedPaidProfile(database);
		const [pulled, old, damagedOld] = [userUnit(), userUnit(), userUnit()];
		await applyUserPullPage(database, userScope, {
			...emptyPull(1),
			changes: [unitChange(pulled, 1)]
		});
		await database.unitAliases.bulkPut([old, damagedOld]);
		const context = { database, authSlotId, originDeviceId: await deviceIdOf(database) };
		const [edited, damagedEdit] = [uuidv7(), uuidv7()];
		for (const id of [damagedEdit, edited]) {
			await upsertTaxonomyRecord({ ...context, occurredAt: timestamp }, 'unitAlias', unitDraft(id));
		}
		const damagedIds = [pulled.id, damagedOld.id, damagedEdit];
		for (const id of damagedIds) await database.unitAliases.update(id, { alias: '' });
		const damagedRows = await database.unitAliases.bulkGet(damagedIds);
		const pushes: PushRequest[] = [];
		const backfills: BackfillRequest[] = [];
		let bootstrapped = false;
		const coordinator = createUserSyncCoordinator({
			database,
			authSlotId,
			workosUserId: userId,
			transport: {
				...validatingTransport(pushes),
				pull: async (_slot, request) => {
					if (!bootstrapped) {
						throw new SyncBootstrapRequired({
							code: 'cursor_expired',
							message: 'expired',
							retainedFloor: 0,
							bootstrapGeneration: 1
						});
					}
					return emptyPull(request.after);
				},
				// The server holds nothing, so it asks to delete whatever it knows this device had.
				bootstrap: async (_slot, request) => {
					bootstrapped = true;
					return {
						protocolVersion: 1,
						aggregates: [],
						instructions: reconciliationInstructions(request.manifest, new Set()),
						throughSequence: 1,
						retainedFloor: 0,
						bootstrapGeneration: 1,
						hasMore: false,
						nextEntityKey: null
					};
				},
				backfill: recordingBackfill(backfills)
			},
			environment: environment({ saveData: false })
		});

		await expect(coordinator.syncNow()).resolves.toBe('complete');

		expect(pushes.flatMap(({ mutations }) => mutations.map(({ entityId }) => entityId))).toEqual([
			edited
		]);
		expect(backfilledIds(backfills)).toEqual([old.id]);
		expect(await database.unitAliases.bulkGet(damagedIds)).toEqual(damagedRows);
		expect((await outboxRowFor(database, damagedEdit)).status).toBe('pending');
	});

	test('counts a pulled record as server-acknowledged, so its later absence deletes it', async () => {
		const database = await openDatabase();
		const unit = userUnit();

		await applyUserPullPage(database, userScope, {
			...emptyPull(1),
			changes: [unitChange(unit, 1)]
		});

		const manifest = await buildUserSnapshotManifest(database, userId);
		expect(manifest).toEqual([
			expect.objectContaining({ entityId: unit.id, previousServerAck: true })
		]);
		expect(reconciliationInstructions(manifest, new Set())).toEqual([
			{ entityKind: 'unitAlias', entityId: unit.id, action: 'delete_acknowledged_absence' }
		]);
	});

	test('a library larger than one request can list still reloads, up to its last record', async () => {
		const database = await openDatabase();
		await seedPaidProfile(database);
		const template = userUnit();
		const ids = Array.from({ length: 5_001 }, () => uuidv7()).toSorted();
		await database.unitAliases.bulkPut(ids.map((id) => ({ ...template, id })));
		const gone = ids.at(-1)!;
		await applyUserPullPage(database, userScope, {
			...emptyPull(1),
			changes: [unitChange({ ...template, id: gone }, 1)]
		});
		let expired = true;
		const coordinator = createUserSyncCoordinator({
			database,
			authSlotId,
			workosUserId: userId,
			transport: {
				...noOpTransport(),
				pull: async (_slot, request) => {
					if (!expired) return emptyPull(request.after);
					expired = false;
					throw new SyncBootstrapRequired({
						code: 'cursor_expired',
						message: 'expired',
						retainedFloor: 1,
						bootstrapGeneration: 1
					});
				},
				bootstrap: async (_slot, request) =>
					bootstrapUserSync(
						{
							...acceptingRepository(),
							bootstrap: async () => ({
								retainedFloor: 1,
								latestSequence: 1,
								bootstrapGeneration: 1,
								aggregates: [],
								authoritativeIds: new Set(
									ids.filter((id) => id !== gone).map((id) => syncEntityKey('unitAlias', id))
								),
								nextEntityKey: null
							})
						},
						userId,
						Schema.decodeUnknownSync(BootstrapRequestSchema)(request)
					)
			},
			environment: environment()
		});

		await expect(coordinator.syncNow()).resolves.toBe('complete');

		const kept = new Set(await database.unitAliases.toCollection().primaryKeys());
		expect(ids.filter((id) => !kept.has(id))).toEqual([gone]);
	}, 30_000);

	test('keeps an edit committed between bootstrap pages', async () => {
		const database = await openDatabase();
		await seedPaidProfile(database);
		const [first, second] = [userUnit({ alias: 'first' }), userUnit({ alias: 'second' })].toSorted(
			(left, right) => left.id.localeCompare(right.id)
		);
		const log: SyncChange[] = [unitChange(first, 1), unitChange(second, 2)];
		const latest = () =>
			[...Map.groupBy(log, ({ entityId }) => entityId).values()].map((changes) => changes.at(-1)!);
		const repository: UserSyncRepository = {
			...acceptingRepository(),
			bootstrap: async (_workosUserId, page) => {
				const held = latest().toSorted((left, right) =>
					syncEntityKey(left.entityKind, left.entityId).localeCompare(
						syncEntityKey(right.entityKind, right.entityId)
					)
				);
				const start = held.findIndex(
					(change) =>
						syncEntityKey(change.entityKind, change.entityId) > (page.afterEntityKey ?? '')
				);
				const selected = held.slice(start < 0 ? 0 : start, (start < 0 ? 0 : start) + page.limit);
				const last = selected.at(-1);
				return {
					retainedFloor: 0,
					bootstrapGeneration: 1,
					latestSequence: log.at(-1)!.sequence,
					aggregates: selected,
					authoritativeIds: new Set(
						latest().map((change) => syncEntityKey(change.entityKind, change.entityId))
					),
					nextEntityKey:
						last && (start < 0 ? 0 : start) + selected.length < held.length
							? syncEntityKey(last.entityKind, last.entityId)
							: null
				};
			}
		};
		let pulls = 0;
		let bootstrapPages = 0;
		const coordinator = createUserSyncCoordinator({
			database,
			authSlotId,
			workosUserId: userId,
			transport: {
				...noOpTransport(),
				pull: async (_slot, request) => {
					pulls += 1;
					if (pulls === 1) {
						throw new SyncBootstrapRequired({
							code: 'cursor_expired',
							message: 'expired',
							retainedFloor: 1,
							bootstrapGeneration: 1
						});
					}
					const changes = log.filter(({ sequence }) => sequence > request.after);
					return { ...emptyPull(log.at(-1)!.sequence), changes };
				},
				bootstrap: async (_slot, request) => {
					const page = await bootstrapUserSync(repository, userId, { ...request, limit: 1 });
					bootstrapPages += 1;
					// Another device edits the first entity while this device is still paging.
					if (bootstrapPages === 1) log.push(unitChange({ ...first, alias: 'renamed' }, 3));
					return page;
				}
			},
			environment: environment()
		});

		await expect(coordinator.syncNow()).resolves.toBe('complete');

		expect(bootstrapPages).toBe(2);
		expect((await database.unitAliases.get(first.id))?.alias).toBe('renamed');
		expect((await database.syncScopes.get(['user', userId]))?.cursor).toBe(3);
	});
});

describe('device backfill budget', () => {
	test('sends one backfill batch per device every 30 seconds across scopes', async () => {
		const database = await openDatabase();
		const bob = 'user_bob';
		await database.unitAliases.bulkPut([userUnit(), userUnit({ submittedByUserId: bob })]);
		const backfills: BackfillRequest[] = [];
		const coordinatorFor = (workosUserId: string, slot: string) =>
			createUserSyncCoordinator({
				database,
				authSlotId: slot,
				workosUserId,
				transport: { ...noOpTransport(), backfill: recordingBackfill(backfills) },
				capabilityResolver: async () => ({
					enabled: true,
					stale: false,
					householdId: 'household_paid'
				}),
				environment: environment({ saveData: false })
			});

		await coordinatorFor(userId, authSlotId).syncNow();
		await coordinatorFor(bob, 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb').syncNow();

		expect(backfills.map(({ audience }) => audience.id)).toEqual([userId]);
	});

	/** Saves a recipe with one line, for 2 cups of `item`. */
	const saveRecipeOf = async (database: MaalDatabase, item: string) =>
		createRecipeFromEditor(
			database,
			{ authSlotId, ownerUserId: userId, originDeviceId: await deviceIdOf(database) },
			{
				title: `Something with ${item}`,
				description: null,
				imageUrl: null,
				sourceUrl: null,
				sourceSiteName: null,
				sourceAuthorName: null,
				sourcePublisherName: null,
				sourceIsBasedOnUrl: null,
				prepTimeMinutes: null,
				cookTimeMinutes: null,
				yield: null,
				ingredients: [{ id: null, amount: '2', unit: 'cups', item }],
				instructions: []
			}
		);

	test('a recipe saved during an upload goes out in the next batch with its foods', async () => {
		const database = await openDatabase();
		await seedPaidProfile(database);
		await saveRecipeOf(database, 'flour');
		// Reading the food names takes longer than the next batch does, as on a phone.
		const readNames = database.foodAliases.toArray.bind(database.foodAliases);
		vi.spyOn(database.foodAliases, 'toArray').mockImplementation((() =>
			Dexie.Promise.resolve(new Promise((resolve) => setTimeout(resolve, 100))).then(() =>
				readNames()
			)) as typeof database.foodAliases.toArray);
		const pushes: PushRequest[] = [];
		const coordinator = createUserSyncCoordinator({
			database,
			authSlotId,
			workosUserId: userId,
			transport: {
				...noOpTransport(),
				push: async (_slot, request) => {
					pushes.push(request);
					if (pushes.length === 1) await saveRecipeOf(database, 'sugar');
					return { protocolVersion: 1, receipts: [], committedThrough: 0 };
				}
			},
			environment: environment()
		});

		await expect(coordinator.syncNow()).resolves.toBe('complete');

		const recipes = pushes
			.flatMap(({ mutations }) => mutations)
			.filter(({ entityKind }) => entityKind === 'recipe');
		expect(recipes.map(({ aggregate }) => aggregate)).toMatchObject([
			{ ingredients: [{ foodId: 'flour' }] },
			{ ingredients: [{ foodId: 'sugar' }] }
		]);
	});

	test('a recipe uploads with the foods its lines were linked to after the save', async () => {
		const database = await openDatabase();
		await seedPaidProfile(database);
		await saveRecipeOf(database, 'flour');
		const pushes: PushRequest[] = [];
		const coordinator = createUserSyncCoordinator({
			database,
			authSlotId,
			workosUserId: userId,
			transport: {
				...noOpTransport(),
				push: async (_slot, request) => {
					pushes.push(request);
					return { protocolVersion: 1, receipts: [], committedThrough: 0 };
				}
			},
			environment: environment()
		});

		await expect(coordinator.syncNow()).resolves.toBe('complete');

		const sent = pushes.flatMap(({ mutations }) => mutations);
		expect(sent.find(({ entityKind }) => entityKind === 'recipe')?.aggregate).toMatchObject({
			ingredients: [{ foodId: 'flour' }]
		});
		expect(sent.find(({ entityKind }) => entityKind === 'recipeVersion')?.aggregate).toMatchObject({
			recipe: { ingredients: [{ foodId: 'flour' }] }
		});
	});

	test('backfills recipes cooked by upcoming meals first', async () => {
		const database = await openDatabase();
		await seedPaidProfile(database);
		const context = { authSlotId, ownerUserId: userId, originDeviceId: await deviceIdOf(database) };
		const patch = {
			title: 'Soup',
			description: null,
			imageUrl: null,
			sourceUrl: null,
			sourceSiteName: null,
			sourceAuthorName: null,
			sourcePublisherName: null,
			sourceIsBasedOnUrl: null,
			prepTimeMinutes: null,
			cookTimeMinutes: null,
			yield: null,
			ingredients: [],
			instructions: []
		};
		const unplanned = await createRecipeFromEditor(database, context, patch);
		const planned = await createRecipeFromEditor(database, context, { ...patch, title: 'Stew' });
		// Recipes from before the outbox and versions existed: present locally with no sync history.
		await database.outbox.clear();
		await database.recipeVersions.clear();
		await database.meals.put({
			id: uuidv7(),
			householdId: 'household_paid',
			date: '2026-08-22',
			sourceRecipeId: planned.id,
			deletedAt: null
		} as never);
		const backfills: BackfillRequest[] = [];
		const coordinator = createUserSyncCoordinator({
			database,
			authSlotId,
			workosUserId: userId,
			transport: { ...noOpTransport(), backfill: recordingBackfill(backfills) },
			environment: environment({ saveData: false })
		});

		await expect(coordinator.syncNow()).resolves.toBe('complete');

		expect(backfilledIds(backfills)).toEqual([planned.id, unplanned.id]);
	});
});
