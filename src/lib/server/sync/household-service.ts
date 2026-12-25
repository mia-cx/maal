import { CURRENT_PROTOCOL_VERSION } from '$lib/domain/contracts/versions.js';
import type { MutationReceipt } from '$lib/sync/contracts.js';
import type {
	HouseholdBackfillRequest,
	HouseholdBackfillResponse,
	HouseholdBootstrapRequest,
	HouseholdBootstrapResponse,
	HouseholdPullRequest,
	HouseholdPullResponse,
	HouseholdPushRequest,
	HouseholdPushResponse,
	HouseholdSyncMutation
} from '$lib/sync/household-contracts.js';
import {
	assertHouseholdMutationActor,
	decodeHouseholdSyncAggregate,
	isAllowedHouseholdConflictGroup
} from '$lib/sync/household-entities.js';

import {
	RECIPE_VERSION_PENDING,
	SOURCE_RECIPE_PENDING,
	ServerSyncBootstrapRequired,
	ServerSyncMalformedRequest,
	ServerSyncUnavailable
} from './errors.js';
import {
	householdReconciliationInstructions,
	type HouseholdSyncRepository
} from './household-repository.js';

const assertMutation = (
	householdId: string,
	actorUserId: string,
	mutation: HouseholdSyncMutation
): void => {
	try {
		const decoded = decodeHouseholdSyncAggregate(
			mutation.entityKind,
			mutation.entityId,
			householdId,
			mutation.aggregate
		);
		assertHouseholdMutationActor(mutation.entityKind, actorUserId, decoded.aggregate);
		if (
			mutation.conflictGroups.some(
				(group) => !isAllowedHouseholdConflictGroup(mutation.entityKind, group)
			)
		) {
			throw new Error('conflict group mismatch');
		}
		if ((mutation.operation === 'delete') !== (decoded.aggregate.deletedAt !== null)) {
			throw new Error('deletion operation mismatch');
		}
	} catch {
		throw new ServerSyncMalformedRequest({
			code: 'invalid_household_aggregate',
			message: 'A mutation is outside its household or actor boundary.'
		});
	}
};

const PENDING_CODES: ReadonlySet<string> = new Set([RECIPE_VERSION_PENDING, SOURCE_RECIPE_PENDING]);

/** Commits the mutations of one push or backfill in order, and returns their receipts. */
const commitMutations = async (
	repository: HouseholdSyncRepository,
	householdId: string,
	actorUserId: string,
	request: HouseholdPushRequest | HouseholdBackfillRequest,
	mode: 'live' | 'backfill',
	now: () => Date
): Promise<MutationReceipt[]> => {
	const receipts: MutationReceipt[] = [];
	// A request arrives once, whatever else D1 gets while its changes are committed.
	const receivedAt = now().toISOString();
	for (const mutation of request.mutations) assertMutation(householdId, actorUserId, mutation);
	for (const mutation of request.mutations) {
		try {
			receipts.push(
				await repository.commit({
					householdId,
					actorUserId,
					deviceId: request.deviceId,
					mutation,
					mode,
					receivedAt
				})
			);
		} catch (error) {
			// It gets no receipt, so the device sends it again later. The version may take long, and must
			// not hold up the rest. A check-in on a meal that waits is refused, and waits with it.
			if (!(error instanceof ServerSyncUnavailable) || !PENDING_CODES.has(error.code)) throw error;
		}
	}
	return receipts;
};

export const pullHouseholdSync = async (
	repository: HouseholdSyncRepository,
	householdId: string,
	request: HouseholdPullRequest
): Promise<HouseholdPullResponse> => {
	const page = await repository.pull(householdId, request.after, request.limit);
	if (request.after < page.retainedFloor) {
		throw new ServerSyncBootstrapRequired({
			code: 'cursor_expired',
			message: 'The requested cursor is older than the retained change floor.',
			retainedFloor: page.retainedFloor,
			bootstrapGeneration: page.bootstrapGeneration
		});
	}
	return {
		protocolVersion: CURRENT_PROTOCOL_VERSION,
		changes: [...page.changes],
		throughSequence: page.throughSequence,
		retainedFloor: page.retainedFloor,
		bootstrapGeneration: page.bootstrapGeneration,
		hasMore: page.hasMore
	};
};

export const pushHouseholdSync = async (
	repository: HouseholdSyncRepository,
	householdId: string,
	actorUserId: string,
	request: HouseholdPushRequest,
	now: () => Date = () => new Date()
): Promise<HouseholdPushResponse> => {
	const receipts = await commitMutations(
		repository,
		householdId,
		actorUserId,
		request,
		'live',
		now
	);
	const state = await repository.readScopeState(householdId);
	return {
		protocolVersion: CURRENT_PROTOCOL_VERSION,
		receipts,
		committedThrough: state.latestSequence
	};
};

export const bootstrapHouseholdSync = async (
	repository: HouseholdSyncRepository,
	householdId: string,
	request: HouseholdBootstrapRequest,
	readerUserId?: string
): Promise<HouseholdBootstrapResponse> => {
	const firstPage = request.afterEntityKey === null;
	const page = await repository.bootstrap(householdId, {
		...(readerUserId ? { readerUserId } : {}),
		afterEntityKey: request.afterEntityKey,
		limit: request.limit,
		manifest: firstPage ? request.manifest : []
	});
	return {
		protocolVersion: CURRENT_PROTOCOL_VERSION,
		aggregates: [...page.aggregates],
		instructions: firstPage
			? householdReconciliationInstructions(request.manifest, page.authoritativeIds)
			: [],
		throughSequence: page.latestSequence,
		retainedFloor: page.retainedFloor,
		bootstrapGeneration: page.bootstrapGeneration,
		hasMore: page.nextEntityKey !== null,
		nextEntityKey: page.nextEntityKey,
		...(page.memberUserIds ? { memberUserIds: page.memberUserIds } : {})
	};
};

export const backfillHouseholdSync = async (
	repository: HouseholdSyncRepository,
	householdId: string,
	actorUserId: string,
	request: HouseholdBackfillRequest,
	now: () => Date = () => new Date()
): Promise<HouseholdBackfillResponse> => {
	const receipts = await commitMutations(
		repository,
		householdId,
		actorUserId,
		request,
		'backfill',
		now
	);
	const state = await repository.readScopeState(householdId);
	const lastMutation = request.mutations.at(-1);
	return {
		protocolVersion: CURRENT_PROTOCOL_VERSION,
		receipts,
		committedThrough: state.latestSequence,
		checkpoint: {
			...request.checkpoint,
			lastAggregateId: lastMutation?.entityId ?? request.checkpoint.lastAggregateId,
			processedCount: request.checkpoint.processedCount + request.mutations.length
		}
	};
};
