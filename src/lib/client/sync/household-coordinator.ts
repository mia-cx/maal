import { Schema } from 'effect';
import { uuidv7 } from 'uuidv7';

import {
	acquireSyncLease,
	releaseSyncLease,
	renewSyncLease,
	type SyncLease
} from '$lib/client/local/leases.js';
import type { MaalDatabase } from '$lib/client/local/database.js';
import { decodedOrNull } from '$lib/client/local/decode-rows.js';
import { endAbsentMemberships, endLocalMembership } from '$lib/client/local/households.js';
import { markProfileReauthRequired } from '$lib/client/local/profiles.js';
import type { OutboxRecord } from '$lib/client/local/records.js';
import { readPlanGrants, setPlanGrant } from '$lib/client/plan-grants.js';
import { comparablePlan } from '$lib/domain/billing/capability.js';
import {
	CURRENT_PROTOCOL_VERSION,
	CURRENT_SCHEMA_VERSION
} from '$lib/domain/contracts/versions.js';
import type { HouseholdPermission } from '$lib/domain/household/contracts.js';
import { householdWritePermission } from '$lib/domain/household/permissions.js';
import {
	SyncBootstrapRequired,
	SyncCapabilityDenied,
	SyncLeaseLost,
	SyncPermissionDenied,
	SyncTransportError,
	SyncUnauthenticated
} from '$lib/sync/contracts.js';
import {
	HOUSEHOLD_ROLE_REFUSED,
	HOUSEHOLD_SYNC_ENTITY_KINDS,
	HouseholdSyncEntityKindSchema,
	type HouseholdBackfillCheckpoint,
	type HouseholdSyncEntityKind,
	type HouseholdSyncMutation
} from '$lib/sync/household-contracts.js';
import {
	assertHouseholdMutationActor,
	decodeHouseholdSyncAggregate,
	HOUSEHOLD_SYNC_ENTITY_DESCRIPTORS
} from '$lib/sync/household-entities.js';

import { manifestParts } from './apply.js';
import {
	applyHouseholdBootstrap,
	applyHouseholdMutationReceipts,
	applyHouseholdPullPage,
	buildHouseholdSnapshotManifest,
	dropRefusedHouseholdChanges
} from './household-apply.js';
import {
	resolveLocalHouseholdSyncCapability,
	type LocalHouseholdSyncCapability
} from './household-capability.js';
import {
	backfillIneligibleKeys,
	claimBackfillSlot,
	currentBackfillRows,
	mealPriorityKey,
	rowsForOneRequest
} from './backfill.js';
import type { HouseholdSyncTransport } from './household-transport.js';
import { FOREGROUND_PULL_INTERVAL_MS, type UserSyncEnvironment } from './coordinator.js';
import {
	coalesceOutbox,
	coveredRows,
	deletionGroupFor,
	dueRecords,
	expandReceipts,
	firstRejectionCode,
	markSending,
	pushIsolatingRejections,
	readAnswers,
	requeue,
	requeueUnanswered,
	retryDelay,
	scopeOutbox,
	type CoalescedMutation,
	type OutboxAggregate,
	type PushOutcome
} from './outbox.js';

export const HOUSEHOLD_BACKFILL_BATCH_SIZE = 25;
export const HOUSEHOLD_BACKFILL_MAX_BYTES = 256 * 1024;
export const HOUSEHOLD_BACKFILL_SINGLE_RECORD_MAX_BYTES = 1024 * 1024;
export const HOUSEHOLD_BACKFILL_INTERVAL_MS = 30_000;
const LEASE_TTL_MS = 60_000;
const PULL_PAGE_SIZE = 100;

const BACKFILL_ENTITY_ORDER: readonly HouseholdSyncEntityKind[] = [
	'household',
	// D1 links ingredients and names to these rows, so each goes before what refers to it.
	'unit',
	'food',
	'unitAlias',
	'foodAlias',
	'foodWeight',
	'meal',
	'meal_check_in',
	'groceryItem',
	'groceryMark',
	'pantryItem',
	'householdAppliance',
	'householdFoodDisplayPreference',
	'householdUnitDisplayPreference'
];

export type HouseholdSyncRunState =
	'disabled' | 'offline' | 'hidden' | 'busy' | 'complete' | 'blocked' | 'reauthRequired';

export interface HouseholdSyncCoordinatorOptions {
	readonly database: MaalDatabase;
	readonly authSlotId: string;
	readonly workosUserId: string;
	readonly householdId: string;
	readonly transport: HouseholdSyncTransport;
	readonly environment?: UserSyncEnvironment;
	readonly capabilityResolver?: (
		database: MaalDatabase,
		workosUserId: string,
		householdId: string,
		now: Date
	) => Promise<LocalHouseholdSyncCapability>;
	readonly now?: () => Date;
	readonly coordinatorId?: string;
}

export interface HouseholdSyncCoordinator {
	start(): void;
	stop(): void;
	syncNow(): Promise<HouseholdSyncRunState>;
	notifyLocalMutation(): void;
	resumeAfterCapabilityRefresh(): void;
	state(): HouseholdSyncRunState;
}

const browserEnvironment = (): UserSyncEnvironment => ({
	isOnline: () => typeof navigator === 'undefined' || navigator.onLine,
	isVisible: () => typeof document === 'undefined' || document.visibilityState === 'visible',
	isSaveDataEnabled: () => {
		if (typeof navigator === 'undefined') return false;
		return Boolean(
			(navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData
		);
	},
	on: (event, listener) => {
		if (event === 'online') {
			if (typeof window === 'undefined') return () => undefined;
			window.addEventListener('online', listener);
			return () => window.removeEventListener('online', listener);
		}
		if (typeof document === 'undefined') return () => undefined;
		const visibilityListener = () => {
			if (document.visibilityState === 'visible') listener();
		};
		document.addEventListener('visibilitychange', visibilityListener);
		return () => document.removeEventListener('visibilitychange', visibilityListener);
	}
});

const utc = (date: Date): `${string}Z` => date.toISOString() as `${string}Z`;
const backfillFlag = (record: OutboxRecord): boolean => record.backfill === true;
const isHouseholdEntityKind = (kind: string): kind is HouseholdSyncEntityKind =>
	(HOUSEHOLD_SYNC_ENTITY_KINDS as readonly string[]).includes(kind);

/** Every due interactive row of the household, oldest first. Rows of other auth slots stay put. */
const selectInteractiveOutbox = async (
	database: MaalDatabase,
	authSlotId: string,
	householdId: string,
	now: Date
): Promise<OutboxRecord[]> =>
	dueRecords(
		(await scopeOutbox(database, 'household', householdId)).filter(
			(row) =>
				row.authSlotId === authSlotId && isHouseholdEntityKind(row.entityKind) && !backfillFlag(row)
		),
		now
	);

/**
 * True for a check-in whose meal is damaged here and was never on the server. The server rejects a
 * check-in on a meal it does not have, and a rejected change is never sent again, so the check-in
 * waits until its meal can upload.
 */
const waitsForDamagedMeal = async (
	database: MaalDatabase,
	householdId: string,
	entityKind: HouseholdSyncEntityKind,
	{ mealId }: Record<string, unknown>
): Promise<boolean> => {
	if (entityKind !== 'meal_check_in' || typeof mealId !== 'string') return false;
	const meal = await database.meals.get(mealId);
	if (meal === undefined) return false;
	const readable = decodedOrNull(() =>
		decodeHouseholdSyncAggregate('meal', mealId, householdId, meal)
	);
	if (readable !== null) return false;
	const acknowledged = await database.outbox
		.where('aggregateId')
		.equals(mealId)
		.filter(({ entityKind, status }) => entityKind === 'meal' && status === 'acknowledged')
		.first();
	return acknowledged === undefined;
};

const loadAggregate = async (
	database: MaalDatabase,
	householdId: string,
	workosUserId: string,
	row: OutboxRecord
): Promise<OutboxAggregate | null> => {
	const entityKind = Schema.decodeUnknownSync(HouseholdSyncEntityKindSchema)(row.entityKind);
	const descriptor = HOUSEHOLD_SYNC_ENTITY_DESCRIPTORS[entityKind];
	const source = row.snapshot ?? (await database.table(descriptor.store).get(row.aggregateId));
	const decoded = decodedOrNull(() =>
		decodeHouseholdSyncAggregate(entityKind, row.aggregateId, householdId, source)
	);
	if (decoded === null) return null;
	assertHouseholdMutationActor(entityKind, workosUserId, decoded.aggregate);
	if (await waitsForDamagedMeal(database, householdId, entityKind, decoded.aggregate)) return null;
	return {
		aggregate: decoded.aggregate,
		deletionGroup: deletionGroupFor(descriptor.conflictGroups)
	};
};

const toMutation = ({
	host,
	conflictGroups,
	operation,
	aggregate
}: CoalescedMutation): HouseholdSyncMutation => ({
	schemaVersion: CURRENT_SCHEMA_VERSION,
	mutationId: host.mutationId,
	originDeviceId: host.originDeviceId,
	entityKind: Schema.decodeUnknownSync(HouseholdSyncEntityKindSchema)(host.entityKind),
	entityId: host.aggregateId,
	conflictGroups,
	operation,
	occurredAt: host.occurredAt,
	aggregate
});

/** Backfill rows carry their own snapshot and groups, so they are sent as prepared. */
const hydrateMutation = async (
	database: MaalDatabase,
	householdId: string,
	workosUserId: string,
	row: OutboxRecord
): Promise<HouseholdSyncMutation> => {
	const entityKind = Schema.decodeUnknownSync(HouseholdSyncEntityKindSchema)(row.entityKind);
	const source =
		row.snapshot ??
		(await database
			.table(HOUSEHOLD_SYNC_ENTITY_DESCRIPTORS[entityKind].store)
			.get(row.aggregateId));
	const decoded = decodeHouseholdSyncAggregate(entityKind, row.aggregateId, householdId, source);
	assertHouseholdMutationActor(entityKind, workosUserId, decoded.aggregate);
	const storedGroups = Array.isArray(row.backfillConflictGroups)
		? row.backfillConflictGroups.filter((group): group is string => typeof group === 'string')
		: [];
	const clocks = decoded.aggregate.conflictClocks;
	const clockGroups =
		typeof clocks === 'object' && clocks !== null && !Array.isArray(clocks)
			? Object.entries(clocks)
					.filter(([, value]) => {
						if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
						return (value as { mutationId?: unknown }).mutationId === row.mutationId;
					})
					.map(([group]) => group)
			: [];
	const conflictGroups =
		storedGroups.length > 0
			? storedGroups
			: clockGroups.length > 0
				? clockGroups
				: [row.conflictGroup];
	return {
		schemaVersion: CURRENT_SCHEMA_VERSION,
		mutationId: row.mutationId,
		originDeviceId: row.originDeviceId,
		entityKind,
		entityId: row.aggregateId,
		conflictGroups: conflictGroups as [string, ...string[]],
		operation: row.operation,
		occurredAt: row.occurredAt,
		aggregate: decoded.aggregate
	};
};

const priorityKeyFor = (
	entityKind: HouseholdSyncEntityKind,
	record: Record<string, unknown>,
	now: Date
): string => {
	const entityId = entityKind === 'household' ? record.householdId : record.id;
	if (entityKind !== 'meal') return `5:${String(entityId)}`;
	return mealPriorityKey(record.date, String(record.id), now);
};

const belongsToHousehold = async (
	database: MaalDatabase,
	householdId: string,
	workosUserId: string,
	entityKind: HouseholdSyncEntityKind,
	record: Record<string, unknown>
): Promise<boolean> => {
	if (entityKind !== 'meal_check_in') return record.householdId === householdId;
	if (record.reporterUserId !== workosUserId) return false;
	if (typeof record.mealId !== 'string') return false;
	const meal = await database.meals.get(record.mealId);
	return meal?.householdId === householdId;
};

/**
 * The household's records still to backfill, most urgent first. Records with any upload outcome are
 * skipped, so a pass always moves forward. A damaged record has none, so it stays in the list.
 */
const recordsForBackfill = async (
	database: MaalDatabase,
	householdId: string,
	workosUserId: string,
	entityKind: HouseholdSyncEntityKind,
	now: Date
): Promise<{ record: Record<string, unknown>; priorityKey: string }[]> => {
	const descriptor = HOUSEHOLD_SYNC_ENTITY_DESCRIPTORS[entityKind];
	const rows = (await database.table(descriptor.store).toArray()) as Record<string, unknown>[];
	const ineligible = await backfillIneligibleKeys(database, 'household', householdId);
	const selected: { record: Record<string, unknown>; priorityKey: string }[] = [];
	for (const record of rows) {
		const entityId = entityKind === 'household' ? record.householdId : record.id;
		if (ineligible.has(`${entityKind}\u0000${String(entityId)}`)) continue;
		if (!(await belongsToHousehold(database, householdId, workosUserId, entityKind, record)))
			continue;
		selected.push({ record, priorityKey: priorityKeyFor(entityKind, record, now) });
	}
	return selected.toSorted((left, right) => left.priorityKey.localeCompare(right.priorityKey));
};

const prepareBackfill = async (
	database: MaalDatabase,
	authSlotId: string,
	workosUserId: string,
	householdId: string,
	deviceId: string,
	permissions: readonly HouseholdPermission[],
	now: Date
): Promise<{ rows: OutboxRecord[]; checkpoint: HouseholdBackfillCheckpoint } | null> => {
	const existing = await currentBackfillRows(
		database,
		(await scopeOutbox(database, 'household', householdId)).filter(
			(row) => row.authSlotId === authSlotId && backfillFlag(row)
		),
		HOUSEHOLD_SYNC_ENTITY_DESCRIPTORS
	);
	const dueOf = (rows: readonly OutboxRecord[]) => {
		const due = rows
			.filter((row) => Date.parse(row.nextAttemptAt) <= now.getTime())
			.toSorted((a, b) =>
				String(a.backfillPriorityKey).localeCompare(String(b.backfillPriorityKey))
			);
		const [first] = due;
		if (!first) return null;
		return {
			rows: rowsForOneRequest(due, HOUSEHOLD_BACKFILL_BATCH_SIZE, HOUSEHOLD_BACKFILL_MAX_BYTES),
			checkpoint: {
				entityKind: Schema.decodeUnknownSync(HouseholdSyncEntityKindSchema)(first.entityKind),
				lastAggregateId: (first.backfillPreviousId as string | null | undefined) ?? null,
				processedCount: Number(first.backfillProcessedCount ?? 0),
				priorityBoundary: (first.backfillPreviousPriority as string | null | undefined) ?? null
			}
		};
	};
	// Records the server is not ready for yet don't hold up the others. They go once nothing else does.
	const unsent = existing.filter(({ backfillWaiting }) => backfillWaiting !== true);
	if (unsent.length > 0) return dueOf(unsent);

	for (const entityKind of BACKFILL_ENTITY_ORDER) {
		// The checkpoint stays open: another member on this device, or a new role, may still upload it.
		if (!permissions.includes(householdWritePermission(entityKind))) continue;
		const key: [string, string, string] = ['household', householdId, entityKind];
		const checkpoint = await database.backfillCheckpoints.get(key);
		if (checkpoint?.state === 'complete') continue;
		if (
			checkpoint?.lastAttemptAt &&
			now.getTime() - Date.parse(checkpoint.lastAttemptAt) < HOUSEHOLD_BACKFILL_INTERVAL_MS
		) {
			return null;
		}
		const records = await recordsForBackfill(database, householdId, workosUserId, entityKind, now);
		if (records.length === 0) {
			await database.backfillCheckpoints.put({
				scopeKind: 'household',
				scopeId: householdId,
				entityKind,
				priorityBoundary: checkpoint?.priorityBoundary ?? null,
				lastAggregateId: checkpoint?.lastAggregateId ?? null,
				processedCount: checkpoint?.processedCount ?? 0,
				state: 'complete',
				lastAttemptAt: utc(now)
			});
			continue;
		}

		const rows: OutboxRecord[] = [];
		const terminalRows: OutboxRecord[] = [];
		const mutations: HouseholdSyncMutation[] = [];
		let requestCheckpoint: HouseholdBackfillCheckpoint = {
			entityKind,
			lastAggregateId: checkpoint?.lastAggregateId ?? null,
			processedCount: checkpoint?.processedCount ?? 0,
			priorityBoundary: checkpoint?.priorityBoundary ?? null
		};
		for (const { record, priorityKey } of records) {
			const entityId = entityKind === 'household' ? record.householdId : record.id;
			const decoded = decodedOrNull(() =>
				decodeHouseholdSyncAggregate(entityKind, String(entityId), householdId, record)
			);
			if (decoded === null) continue;
			assertHouseholdMutationActor(entityKind, workosUserId, decoded.aggregate);
			if (await waitsForDamagedMeal(database, householdId, entityKind, decoded.aggregate)) continue;
			const mutationId = uuidv7();
			const clocks = decoded.aggregate.conflictClocks;
			const conflictGroups =
				typeof clocks === 'object' && clocks !== null && !Array.isArray(clocks)
					? Object.keys(clocks)
					: [];
			const groups =
				conflictGroups.length > 0
					? conflictGroups
					: [...HOUSEHOLD_SYNC_ENTITY_DESCRIPTORS[entityKind].conflictGroups];
			const mutation: HouseholdSyncMutation = {
				schemaVersion: CURRENT_SCHEMA_VERSION,
				mutationId,
				originDeviceId: deviceId,
				entityKind,
				entityId: decoded.entityId,
				conflictGroups: groups as [string, ...string[]],
				operation: decoded.aggregate.deletedAt === null ? 'upsert' : 'delete',
				occurredAt: decoded.aggregate.updatedAt as `${string}Z`,
				aggregate: decoded.aggregate
			};
			const requestBytes = new TextEncoder().encode(
				JSON.stringify({
					protocolVersion: CURRENT_PROTOCOL_VERSION,
					deviceId,
					audience: { kind: 'household', id: householdId },
					checkpoint: requestCheckpoint,
					mutations: [...mutations, mutation]
				})
			).byteLength;
			if (requestBytes > HOUSEHOLD_BACKFILL_SINGLE_RECORD_MAX_BYTES) {
				if (rows.length > 0) break;
				terminalRows.push({
					mutationId,
					authSlotId,
					scopeKind: 'household',
					scopeId: householdId,
					status: 'rejected',
					occurredAt: mutation.occurredAt,
					aggregateId: mutation.entityId,
					entityKind,
					conflictGroup: groups[0]!,
					operation: mutation.operation,
					originDeviceId: deviceId,
					payload: null,
					nextAttemptAt: utc(now),
					attempts: 0,
					backfill: true,
					rejectionCode: 'backfill_payload_too_large',
					acknowledgedAt: utc(now),
					backfillConflictGroups: groups,
					backfillPriorityKey: priorityKey,
					backfillPreviousPriority: requestCheckpoint.priorityBoundary,
					backfillPreviousId: requestCheckpoint.lastAggregateId,
					backfillProcessedCount: requestCheckpoint.processedCount
				});
				requestCheckpoint = {
					...requestCheckpoint,
					priorityBoundary: priorityKey,
					lastAggregateId: mutation.entityId,
					processedCount: requestCheckpoint.processedCount + 1
				};
				continue;
			}
			if (
				rows.length > 0 &&
				(rows.length >= HOUSEHOLD_BACKFILL_BATCH_SIZE ||
					requestBytes > HOUSEHOLD_BACKFILL_MAX_BYTES)
			) {
				break;
			}
			mutations.push(mutation);
			rows.push({
				mutationId,
				authSlotId,
				scopeKind: 'household',
				scopeId: householdId,
				status: 'pending',
				occurredAt: mutation.occurredAt,
				aggregateId: mutation.entityId,
				entityKind,
				conflictGroup: groups[0]!,
				operation: mutation.operation,
				originDeviceId: deviceId,
				payload: null,
				nextAttemptAt: utc(now),
				attempts: 0,
				backfill: true,
				snapshot: decoded.aggregate,
				backfillConflictGroups: groups,
				backfillPriorityKey: priorityKey,
				backfillPreviousPriority: requestCheckpoint.priorityBoundary,
				backfillPreviousId: requestCheckpoint.lastAggregateId,
				backfillProcessedCount: requestCheckpoint.processedCount
			});
		}
		// Only damaged records, or check-ins waiting for one, are left. The checkpoint stays open, so
		// they upload once they decode.
		if (rows.length === 0 && terminalRows.length === 0) continue;
		if (rows.length === 0) {
			await database.transaction('rw', database.outbox, database.backfillCheckpoints, async () => {
				await database.outbox.bulkAdd(terminalRows);
				await database.backfillCheckpoints.put({
					scopeKind: 'household',
					scopeId: householdId,
					entityKind,
					priorityBoundary: requestCheckpoint.priorityBoundary,
					lastAggregateId: requestCheckpoint.lastAggregateId,
					processedCount: requestCheckpoint.processedCount,
					state: 'complete',
					lastAttemptAt: utc(now)
				});
			});
			continue;
		}
		await database.transaction('rw', database.outbox, database.backfillCheckpoints, async () => {
			await database.outbox.bulkAdd([...terminalRows, ...rows]);
			await database.backfillCheckpoints.put({
				scopeKind: 'household',
				scopeId: householdId,
				entityKind,
				priorityBoundary: requestCheckpoint.priorityBoundary,
				lastAggregateId: requestCheckpoint.lastAggregateId,
				processedCount: requestCheckpoint.processedCount,
				state: 'running',
				lastAttemptAt: utc(now)
			});
		});
		return {
			rows,
			checkpoint: requestCheckpoint
		};
	}
	return dueOf(existing);
};

export const createHouseholdSyncCoordinator = (
	options: HouseholdSyncCoordinatorOptions
): HouseholdSyncCoordinator => {
	const environment = options.environment ?? browserEnvironment();
	const resolveCapability = options.capabilityResolver ?? resolveLocalHouseholdSyncCapability;
	const now = options.now ?? (() => new Date());
	const coordinatorId = options.coordinatorId ?? uuidv7();
	let currentState: HouseholdSyncRunState = 'disabled';
	let active: Promise<HouseholdSyncRunState> | null = null;
	let started = false;
	let terminalBlocked = false;
	let rerunWhenSettled = false;
	let retryAttempt = 0;
	let timer: ReturnType<typeof setTimeout> | null = null;
	let timerDueAt = 0;
	let unsubscribe: (() => void)[] = [];
	const applyScope = { authSlotId: options.authSlotId, householdId: options.householdId };

	const deviceId = async (): Promise<string> => {
		const record = await options.database.meta.get('deviceId');
		if (typeof record?.value !== 'string') throw new TypeError('The device ID is unavailable.');
		return record.value;
	};

	const renew = async (lease: SyncLease): Promise<SyncLease> => {
		const renewed = await renewSyncLease(options.database, {
			...lease,
			ttlMilliseconds: LEASE_TTL_MS,
			now: now()
		});
		if (!renewed)
			throw new SyncLeaseLost({ code: 'lease_lost', message: 'Another tab owns sync.' });
		return renewed;
	};

	/**
	 * Replaces what this device holds of the household with the server's current version. A device
	 * that is `upToDate` only wants that version back, so it lists nothing. Its cursor stays, and the
	 * next pull finishes the picture.
	 */
	const bootstrapAll = async (
		id: string,
		renewLease: () => Promise<void>,
		{ upToDate = false } = {}
	): Promise<void> => {
		const { first, others } = manifestParts(
			upToDate ? [] : await buildHouseholdSnapshotManifest(options.database, options.householdId)
		);
		const request = {
			protocolVersion: CURRENT_PROTOCOL_VERSION,
			deviceId: id,
			audience: { kind: 'household', id: options.householdId }
		} as const;
		const scope = await options.database.syncScopes.get(['household', options.householdId]);
		const known = await options.database.memberships
			.where('householdId')
			.equals(options.householdId)
			.toArray();
		let afterEntityKey: string | null = null;
		// Each answer is a fresh snapshot, so an edit committed between two can sit below the last
		// one's sequence. The cursor stays at the first one's so the next pull gets it.
		let throughSequence = (upToDate ? scope?.cursor : null) ?? Number.POSITIVE_INFINITY;
		for (const manifest of others) {
			const response = await options.transport.bootstrap(options.authSlotId, {
				...request,
				manifest,
				afterEntityKey: null,
				limit: 1
			});
			throughSequence = Math.min(throughSequence, response.throughSequence);
			// The pages below bring the records. This is only about the ones that are gone.
			await applyHouseholdBootstrap(
				options.database,
				applyScope,
				{ ...response, aggregates: [], hasMore: true },
				now()
			);
			await renewLease();
		}
		do {
			const response = await options.transport.bootstrap(options.authSlotId, {
				...request,
				manifest: afterEntityKey === null ? first : [],
				afterEntityKey,
				limit: PULL_PAGE_SIZE
			});
			throughSequence = Math.min(throughSequence, response.throughSequence);
			// Before the page moves the cursor, so a stop in between asks for the members again.
			if (response.memberUserIds) {
				const { database } = options;
				const members = new Set(response.memberUserIds);
				await database.transaction('rw', database.tables, () =>
					endAbsentMemberships(database, known, members, utc(now()))
				);
			}
			await applyHouseholdBootstrap(
				options.database,
				applyScope,
				{ ...response, throughSequence },
				now()
			);
			await renewLease();
			afterEntityKey = response.nextEntityKey;
		} while (afterEntityKey !== null);
	};

	/**
	 * When the server refused changes of this kind for the member's role, drops them and puts its
	 * version back, so sync goes on. `false` for any other error. The server's version comes first: if
	 * that fails, the changes are still waiting, and the next attempt gets here again.
	 */
	const takeBackRefused = async (
		error: unknown,
		entityKind: string,
		id: string,
		renewLease: () => Promise<void>
	): Promise<boolean> => {
		if (!(error instanceof SyncPermissionDenied) || error.code !== HOUSEHOLD_ROLE_REFUSED) {
			return false;
		}
		await bootstrapAll(id, renewLease, { upToDate: true });
		await dropRefusedHouseholdChanges(
			options.database,
			applyScope,
			options.workosUserId,
			householdWritePermission(entityKind),
			now()
		);
		return true;
	};

	const pullAll = async (id: string, renewLease: () => Promise<void>): Promise<void> => {
		for (;;) {
			const scope = await options.database.syncScopes.get(['household', options.householdId]);
			try {
				const response = await options.transport.pull(options.authSlotId, {
					protocolVersion: CURRENT_PROTOCOL_VERSION,
					deviceId: id,
					audience: { kind: 'household', id: options.householdId },
					after: scope?.cursor ?? 0,
					limit: PULL_PAGE_SIZE
				});
				await applyHouseholdPullPage(options.database, applyScope, response, now());
				await renewLease();
				if (!response.hasMore) return;
			} catch (error) {
				if (!(error instanceof SyncBootstrapRequired)) throw error;
				await bootstrapAll(id, renewLease);
			}
		}
	};

	/** Sends one batch of coalesced rows. Null means nothing due can be sent. */
	const pushInteractive = async (
		id: string,
		aggregates: Map<string, OutboxAggregate>,
		renewLease: () => Promise<void>
	): Promise<PushOutcome | null> => {
		const rows = await selectInteractiveOutbox(
			options.database,
			options.authSlotId,
			options.householdId,
			now()
		);
		// The server refuses a request as a whole, so changes that need another permission go apart.
		let planned: CoalescedMutation[] = [];
		for (const batch of Map.groupBy(rows, (row) =>
			householdWritePermission(row.entityKind)
		).values()) {
			planned = await coalesceOutbox(
				batch,
				(row) => loadAggregate(options.database, options.householdId, options.workosUserId, row),
				aggregates
			);
			if (planned.length > 0) break;
		}
		if (planned.length === 0) return null;
		const sent = coveredRows(planned);
		await markSending(options.database, sent);
		try {
			const scope = await options.database.syncScopes.get(['household', options.householdId]);
			const pushed = await pushIsolatingRejections(planned.map(toMutation), (mutations) =>
				options.transport.push(options.authSlotId, {
					protocolVersion: CURRENT_PROTOCOL_VERSION,
					deviceId: id,
					audience: { kind: 'household', id: options.householdId },
					baseCursor: scope?.cursor ?? null,
					mutations: [...mutations]
				})
			);
			const receipts = expandReceipts(planned, pushed.receipts);
			const answers = await readAnswers(options.database, sent, receipts);
			await applyHouseholdMutationReceipts(
				options.database,
				options.householdId,
				answers.final,
				now()
			);
			await requeueUnanswered(
				options.database,
				sent,
				answers,
				now(),
				HOUSEHOLD_BACKFILL_INTERVAL_MS
			);
			return {
				committedThrough: pushed.committedThrough,
				rejectionCode: firstRejectionCode(answers.final)
			};
		} catch (error) {
			await requeue(options.database, sent, now(), HOUSEHOLD_BACKFILL_INTERVAL_MS);
			if (await takeBackRefused(error, sent[0]!.entityKind, id, renewLease)) {
				return { committedThrough: null, rejectionCode: HOUSEHOLD_ROLE_REFUSED };
			}
			throw error;
		}
	};

	const runBackfill = async (
		id: string,
		permissions: readonly HouseholdPermission[],
		renewLease: () => Promise<void>
	): Promise<number | 'waiting' | null> => {
		if (environment.isSaveDataEnabled()) return null;
		const prepared = await prepareBackfill(
			options.database,
			options.authSlotId,
			options.workosUserId,
			options.householdId,
			id,
			permissions,
			now()
		);
		if (!prepared) return null;
		if (!(await claimBackfillSlot(options.database, 'household', options.householdId, now()))) {
			return 'waiting';
		}
		const mutations = await Promise.all(
			prepared.rows.map((row) =>
				hydrateMutation(options.database, options.householdId, options.workosUserId, row)
			)
		);
		await markSending(options.database, prepared.rows);
		try {
			const sent = await pushIsolatingRejections(mutations, (batch) =>
				options.transport.backfill(options.authSlotId, {
					protocolVersion: CURRENT_PROTOCOL_VERSION,
					deviceId: id,
					audience: { kind: 'household', id: options.householdId },
					checkpoint: prepared.checkpoint,
					mutations: [...batch]
				})
			);
			const answers = await readAnswers(options.database, prepared.rows, sent.receipts);
			await applyHouseholdMutationReceipts(
				options.database,
				options.householdId,
				answers.final,
				now()
			);
			await requeueUnanswered(
				options.database,
				prepared.rows,
				answers,
				now(),
				HOUSEHOLD_BACKFILL_INTERVAL_MS
			);
			const last = prepared.rows.at(-1)!;
			await options.database.backfillCheckpoints.put({
				scopeKind: 'household',
				scopeId: options.householdId,
				entityKind: prepared.checkpoint.entityKind,
				priorityBoundary: String(last.backfillPriorityKey),
				lastAggregateId: last.aggregateId,
				processedCount: prepared.checkpoint.processedCount + prepared.rows.length,
				state: 'pending',
				lastAttemptAt: utc(now())
			});
			return sent.committedThrough ?? 'waiting';
		} catch (error) {
			await requeue(options.database, prepared.rows, now(), HOUSEHOLD_BACKFILL_INTERVAL_MS);
			if (await takeBackRefused(error, prepared.checkpoint.entityKind, id, renewLease)) return null;
			throw error;
		}
	};

	const markMembershipRevoked = async (code: string): Promise<void> => {
		await options.database.transaction('rw', options.database.tables, async () => {
			await endLocalMembership(options.database, {
				householdId: options.householdId,
				workosUserId: options.workosUserId,
				denialCode: code,
				detachedAt: utc(now())
			});
			for (const row of await scopeOutbox(options.database, 'household', options.householdId)) {
				if (row.authSlotId !== options.authSlotId) continue;
				await options.database.outbox.update(row.mutationId, {
					status: 'quarantined',
					rejectionCode: code
				});
			}
		});
	};

	/** `false` when the session was renewed after the refused request, which is then worth a retry. */
	const markTerminal = async (
		error: SyncUnauthenticated | SyncPermissionDenied,
		verifiedAt: string | null
	): Promise<boolean> => {
		if (error instanceof SyncUnauthenticated) {
			const refused = await markProfileReauthRequired(options.database, options.authSlotId, {
				verifiedAt,
				accountRecoverableUntil: error.recoverableUntil
			});
			if (!refused) return false;
			terminalBlocked = true;
			currentState = 'reauthRequired';
		} else {
			terminalBlocked = true;
			currentState = 'blocked';
			if (error.code === 'membership_required' || error.code === 'workos_membership_missing') {
				await markMembershipRevoked(error.code);
			}
		}
		await options.database.syncScopes.update(['household', options.householdId], {
			state: 'blocked',
			lastErrorCode: error.code
		});
		return true;
	};

	/** The household's plan and this person's grant there, to tell whether they changed meanwhile. */
	const planHere = async (): Promise<string> =>
		JSON.stringify([
			comparablePlan(await options.database.billingCapabilities.get(options.householdId)),
			(await readPlanGrants(options.database, options.workosUserId))[options.householdId]
		]);

	const perform = async (): Promise<HouseholdSyncRunState> => {
		if (terminalBlocked) return currentState;
		if (!environment.isOnline()) return (currentState = 'offline');
		if (!environment.isVisible()) return (currentState = 'hidden');
		// Read before the capability, so a plan that changes in between counts as changed.
		const requestPlan = await planHere();
		const capability = await resolveCapability(
			options.database,
			options.workosUserId,
			options.householdId,
			now()
		);
		if (!capability.enabled) return (currentState = 'disabled');
		const verifiedAt =
			(await options.database.authSlots.get(options.authSlotId))?.lastVerifiedAt ?? null;
		const acquired = await acquireSyncLease(options.database, {
			scopeKind: 'household',
			scopeId: options.householdId,
			owner: coordinatorId,
			ttlMilliseconds: LEASE_TTL_MS,
			now: now()
		});
		if (!acquired) {
			currentState = 'busy';
			schedule(1_000);
			return currentState;
		}
		let lease = acquired;
		currentState = 'busy';
		await options.database.syncScopes.update(['household', options.householdId], {
			state: 'syncing'
		});
		try {
			const id = await deviceId();
			const renewCurrentLease = async (): Promise<void> => {
				lease = await renew(lease);
			};
			await pullAll(id, renewCurrentLease);
			// Drain: every batch moves its rows out of the due set, so this ends.
			let pushed = false;
			let rejectionCode: string | null = null;
			const aggregates = new Map<string, OutboxAggregate>();
			let outcome = await pushInteractive(id, aggregates, renewCurrentLease);
			while (outcome !== null) {
				pushed ||= outcome.committedThrough !== null;
				rejectionCode ??= outcome.rejectionCode;
				await renewCurrentLease();
				outcome = await pushInteractive(id, aggregates, renewCurrentLease);
			}
			await renewCurrentLease();
			if (pushed) await pullAll(id, renewCurrentLease);
			const backfilledThrough = await runBackfill(id, capability.permissions, renewCurrentLease);
			await renewCurrentLease();
			if (typeof backfilledThrough === 'number') await pullAll(id, renewCurrentLease);
			currentState = 'complete';
			retryAttempt = 0;
			await options.database.syncScopes.update(['household', options.householdId], {
				state: 'idle',
				lastSuccessAt: utc(now()),
				lastErrorCode: rejectionCode
			});
			schedule(
				backfilledThrough === null ? FOREGROUND_PULL_INTERVAL_MS : HOUSEHOLD_BACKFILL_INTERVAL_MS
			);
			return currentState;
		} catch (error) {
			if (error instanceof SyncCapabilityDenied) {
				// Refused with neither a household plan nor this person's grant. Another profile's grant
				// in the same household is its own and stays. A plan or grant that arrived during the
				// request is newer than this refusal, so it stays too, and sync tries again.
				await options.database.transaction(
					'rw',
					options.database.billingCapabilities,
					options.database.authSlots,
					async () => {
						if ((await planHere()) !== requestPlan) {
							rerunWhenSettled = true;
							return;
						}
						await options.database.billingCapabilities.update(options.householdId, {
							state: 'disabled',
							stale: false,
							validUntil: utc(now())
						});
						await setPlanGrant(
							options.database.authSlots.where('authSlotId').equals(options.authSlotId),
							options.householdId,
							undefined
						);
					}
				);
				currentState = 'disabled';
				return currentState;
			}
			if (
				(error instanceof SyncUnauthenticated || error instanceof SyncPermissionDenied) &&
				(await markTerminal(error, verifiedAt))
			) {
				return currentState;
			}
			await options.database.syncScopes.update(['household', options.householdId], {
				state: error instanceof SyncBootstrapRequired ? 'bootstrapRequired' : 'idle',
				lastErrorCode:
					typeof error === 'object' && error !== null && 'code' in error
						? String(error.code)
						: 'sync_failed'
			});
			throw error;
		} finally {
			await releaseSyncLease(options.database, lease);
		}
	};

	const schedule = (delay = 0): void => {
		if (!started || terminalBlocked) return;
		const dueAt = Date.now() + delay;
		if (timer !== null) {
			if (dueAt >= timerDueAt) return;
			clearTimeout(timer);
		}
		timerDueAt = dueAt;
		timer = setTimeout(() => {
			timer = null;
			void run().catch((error: unknown) => {
				if (terminalBlocked || !started) return;
				const retryable = error instanceof SyncTransportError ? error.retryable : true;
				if (retryable) schedule(retryDelay(retryAttempt++));
			});
		}, delay);
	};
	const run = (): Promise<HouseholdSyncRunState> => {
		active ??= perform().finally(() => {
			active = null;
			if (!rerunWhenSettled) return;
			rerunWhenSettled = false;
			schedule();
		});
		return active;
	};

	return {
		start() {
			if (started) return;
			started = true;
			unsubscribe = [
				environment.on('online', () => schedule()),
				environment.on('visible', () => schedule())
			];
			schedule();
		},
		stop() {
			started = false;
			if (timer !== null) clearTimeout(timer);
			timer = null;
			for (const remove of unsubscribe) remove();
			unsubscribe = [];
		},
		syncNow: run,
		notifyLocalMutation() {
			schedule(250);
		},
		resumeAfterCapabilityRefresh() {
			terminalBlocked = false;
			retryAttempt = 0;
			// A run that already read the old plan would absorb this wake-up, so run once more after it.
			if (active) rerunWhenSettled = true;
			schedule();
		},
		state: () => currentState
	};
};
