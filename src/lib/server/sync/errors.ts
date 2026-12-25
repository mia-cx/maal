import { Data } from 'effect';

interface ServerSyncErrorFields {
	readonly code: string;
	readonly message: string;
}

export class ServerSyncUnauthenticated extends Data.TaggedError('SyncUnauthenticated')<
	ServerSyncErrorFields & {
		/** Until when the account can be restored; set while it is being deleted. */
		readonly recoverableUntil?: string;
	}
> {}
export class ServerSyncIdentityMismatch extends Data.TaggedError(
	'SyncIdentityMismatch'
)<ServerSyncErrorFields> {}
export class ServerSyncCapabilityDenied extends Data.TaggedError(
	'SyncCapabilityDenied'
)<ServerSyncErrorFields> {}
export class ServerSyncPermissionDenied extends Data.TaggedError(
	'SyncPermissionDenied'
)<ServerSyncErrorFields> {}
export class ServerSyncBootstrapRequired extends Data.TaggedError('SyncBootstrapRequired')<
	ServerSyncErrorFields & { readonly retainedFloor: number; readonly bootstrapGeneration: number }
> {}
export class ServerSyncMalformedRequest extends Data.TaggedError(
	'SyncMalformedRequest'
)<ServerSyncErrorFields> {}
/** A check-in names a recipe version that has not reached D1 yet (spec §8.7). */
export const RECIPE_VERSION_PENDING = 'recipe_version_pending' as const;

export class ServerSyncUnavailable extends Data.TaggedError(
	'SyncUnavailable'
)<ServerSyncErrorFields> {}

/**
 * Refuses a commit made from a record that has changed since. `basedOn` is the sequence of its last
 * change when it was read, and `versions` are what D1 holds of it now.
 */
export const requireBasis = (
	basedOn: number | undefined,
	versions: readonly { readonly last_sequence: number }[]
): void => {
	if (basedOn === undefined) return;
	if (basedOn === Math.max(0, ...versions.map(({ last_sequence }) => last_sequence))) return;
	throw new ServerSyncUnavailable({
		code: 'record_changed',
		message: 'The record changed after it was read.'
	});
};
