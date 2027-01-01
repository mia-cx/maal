import { CURRENT_PROTOCOL_VERSION } from '$lib/domain/contracts/versions.js';
import type {
	BackfillRequest,
	BackfillResponse,
	BootstrapRequest,
	BootstrapResponse,
	PullRequest,
	PullResponse,
	PushRequest,
	PushResponse,
	SyncChange
} from '$lib/sync/contracts.js';
import { decodeUserSyncAggregate, isAllowedUserConflictGroup } from '$lib/sync/user-entities.js';

import {
	ServerSyncBootstrapRequired,
	ServerSyncIdentityMismatch,
	ServerSyncMalformedRequest
} from './errors.js';
import { reconciliationInstructions, type UserSyncRepository } from './repository.js';

const assertUserAudience = (workosUserId: string, audience: { kind: 'user'; id: string }): void => {
	if (audience.id !== workosUserId) {
		throw new ServerSyncIdentityMismatch({
			code: 'audience_owner_mismatch',
			message: 'The requested user audience does not belong to the authenticated WorkOS subject.'
		});
	}
};

const assertMutationOwner = (
	workosUserId: string,
	mutation: PushRequest['mutations'][number]
): void => {
	try {
		const decoded = decodeUserSyncAggregate(
			mutation.entityKind,
			mutation.entityId,
			workosUserId,
			mutation.aggregate
		);
		if (
			mutation.conflictGroups.some(
				(group) => !isAllowedUserConflictGroup(mutation.entityKind, group)
			)
		) {
			throw new Error('conflict group mismatch');
		}
		if ((mutation.operation === 'delete') !== (decoded.aggregate.deletedAt !== null)) {
			throw new Error('deletion operation mismatch');
		}
	} catch {
		throw new ServerSyncMalformedRequest({
			code: 'invalid_complete_aggregate',
			message: 'A mutation does not contain an owned complete aggregate.'
		});
	}
};

/**
 * Older apps refuse a whole page when a food preference in it has no `reason`, so they get an empty
 * one. Newer apps drop it.
 */
const readableByOlderApps = (change: SyncChange): SyncChange =>
	change.entityKind === 'userFoodPreference'
		? { ...change, aggregate: { ...(change.aggregate as object), reason: null } }
		: change;

export const pullUserSync = async (
	repository: UserSyncRepository,
	workosUserId: string,
	request: PullRequest
): Promise<PullResponse> => {
	assertUserAudience(workosUserId, request.audience);
	const page = await repository.pull(workosUserId, request.after, request.limit);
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
		changes: page.changes.map(readableByOlderApps),
		throughSequence: page.throughSequence,
		retainedFloor: page.retainedFloor,
		bootstrapGeneration: page.bootstrapGeneration,
		hasMore: page.hasMore
	};
};

export const pushUserSync = async (
	repository: UserSyncRepository,
	workosUserId: string,
	request: PushRequest,
	now: () => Date = () => new Date()
): Promise<PushResponse> => {
	assertUserAudience(workosUserId, request.audience);
	const receipts = [];
	for (const mutation of request.mutations) assertMutationOwner(workosUserId, mutation);
	for (const mutation of request.mutations) {
		receipts.push(
			await repository.commit({
				actorUserId: workosUserId,
				deviceId: request.deviceId,
				mutation,
				mode: 'live',
				receivedAt: now().toISOString()
			})
		);
	}
	const state = await repository.readScopeState(workosUserId);
	return {
		protocolVersion: CURRENT_PROTOCOL_VERSION,
		receipts,
		committedThrough: state.latestSequence
	};
};

export const bootstrapUserSync = async (
	repository: UserSyncRepository,
	workosUserId: string,
	request: BootstrapRequest
): Promise<BootstrapResponse> => {
	assertUserAudience(workosUserId, request.audience);
	const firstPage = request.afterEntityKey === null;
	const page = await repository.bootstrap(workosUserId, {
		afterEntityKey: request.afterEntityKey,
		limit: request.limit,
		manifest: firstPage ? request.manifest : []
	});
	return {
		protocolVersion: CURRENT_PROTOCOL_VERSION,
		aggregates: page.aggregates.map(readableByOlderApps),
		instructions: firstPage
			? reconciliationInstructions(request.manifest, page.authoritativeIds)
			: [],
		throughSequence: page.latestSequence,
		retainedFloor: page.retainedFloor,
		bootstrapGeneration: page.bootstrapGeneration,
		hasMore: page.nextEntityKey !== null,
		nextEntityKey: page.nextEntityKey
	};
};

export const backfillUserSync = async (
	repository: UserSyncRepository,
	workosUserId: string,
	request: BackfillRequest,
	now: () => Date = () => new Date()
): Promise<BackfillResponse> => {
	assertUserAudience(workosUserId, request.audience);
	const receipts = [];
	for (const mutation of request.mutations) assertMutationOwner(workosUserId, mutation);
	for (const mutation of request.mutations) {
		receipts.push(
			await repository.commit({
				actorUserId: workosUserId,
				deviceId: request.deviceId,
				mutation,
				mode: 'backfill',
				receivedAt: now().toISOString()
			})
		);
	}
	const state = await repository.readScopeState(workosUserId);
	return {
		protocolVersion: CURRENT_PROTOCOL_VERSION,
		receipts,
		committedThrough: state.latestSequence,
		checkpoint: {
			...request.checkpoint,
			lastAggregateId: request.mutations.at(-1)?.entityId ?? request.checkpoint.lastAggregateId,
			processedCount: request.checkpoint.processedCount + request.mutations.length
		}
	};
};
