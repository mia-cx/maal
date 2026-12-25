import { Data, Schema } from 'effect';
import { uuidv7 } from 'uuidv7';

import {
	assertAuthSlotCapacity,
	AuthSlotCapacityExceeded,
	AuthSlotMetadata,
	isAuthSlotId,
	type AuthSlotId,
	type AuthSlotMetadata as AuthSlotMetadataType,
	type AuthSlotStatus
} from '$lib/auth-slots/index.js';
import type { MaalDatabase } from '$lib/client/local/database.js';
import {
	detachHouseholdSnapshot,
	endedMembershipIds,
	separateSnapshots
} from '$lib/client/local/households.js';
import {
	activeHouseholdKey,
	markProfileReauthRequired,
	pinResetKey,
	profileLockKey,
	readActiveProfile,
	readLockedActiveProfile,
	signedOutAuthSlotId
} from '$lib/client/local/profiles.js';
import type { AuthSlotRecord, UiStateRecord } from '$lib/client/local/records.js';
import {
	LocaleSchema,
	TimeZoneSchema,
	UtcInstantSchema
} from '$lib/domain/contracts/primitives.js';
import { ProfileSchema, type Profile } from '$lib/domain/household/contracts.js';

export interface AuthCallbackMarker {
	readonly authSlotId: AuthSlotId;
	readonly authStatus: AuthSlotStatus;
}

export type AuthProjectionOutcome =
	| { readonly state: 'authenticated'; readonly profileId: string; readonly authSlotId: AuthSlotId }
	| {
			readonly state: 'stale' | 'reauthRequired';
			readonly profileId: string | null;
			readonly authSlotId: AuthSlotId;
	  };

export class AuthSlotMetadataUnavailable extends Data.TaggedError('AuthSlotMetadataUnavailable')<{
	readonly authSlotId: AuthSlotId;
	readonly status: number | null;
}> {}

export class AuthSlotMetadataInvalid extends Data.TaggedError('AuthSlotMetadataInvalid')<{
	readonly authSlotId: AuthSlotId;
}> {}

export class AuthSlotProjectionIdentityMismatch extends Data.TaggedError(
	'AuthSlotProjectionIdentityMismatch'
)<{
	readonly authSlotId: AuthSlotId;
	readonly expectedUserId: string;
	readonly actualUserId: string;
}> {}

type Fetch = typeof globalThis.fetch;

const callbackStatus = (value: string | null): AuthSlotStatus | null => {
	if (value === 'authenticated' || value === 'stale' || value === 'reauthRequired') return value;
	return null;
};

export const takeAuthCallbackMarker = (
	url: URL,
	replaceHistory: (url: string) => void
): AuthCallbackMarker | null => {
	const rawSlotId = url.searchParams.get('authSlot');
	const rawStatus = url.searchParams.get('authStatus');
	if (rawSlotId === null && rawStatus === null) return null;

	const cleanUrl = new URL(url);
	cleanUrl.searchParams.delete('authSlot');
	cleanUrl.searchParams.delete('authStatus');
	replaceHistory(`${cleanUrl.pathname}${cleanUrl.search}${cleanUrl.hash}`);

	const status = callbackStatus(rawStatus);
	return rawSlotId && isAuthSlotId(rawSlotId) && status
		? { authSlotId: rawSlotId, authStatus: status }
		: null;
};

const displayNameFor = (
	metadata: Extract<AuthSlotMetadataType, { status: 'authenticated' }>
): string => {
	const name = [metadata.firstName, metadata.lastName]
		.filter((part): part is string => typeof part === 'string' && part.trim().length > 0)
		.join(' ')
		.trim();
	return name || metadata.email.split('@')[0] || 'Maal profile';
};

/**
 * The slots holding one of the eight retained sessions (spec §4.1). Signed-out and reauth-required
 * profiles hold none. The profile switcher and the sign-in projection both count with this.
 */
export const retainedAuthSlots = (
	views: readonly {
		readonly profile: Pick<Profile, 'authState'>;
		readonly slot: Pick<AuthSlotRecord, 'authSlotId'> | null;
	}[]
): { authSlotId: AuthSlotId; status: 'authenticated' | 'stale' }[] =>
	views.flatMap(({ profile: { authState }, slot }) =>
		slot &&
		isAuthSlotId(slot.authSlotId) &&
		(authState === 'authenticated' || authState === 'stale')
			? [{ authSlotId: slot.authSlotId, status: authState }]
			: []
	);

const safeLocale = (value: string): string => (Schema.is(LocaleSchema)(value) ? value : 'en-US');
const safeTimeZone = (value: string | null): string | null =>
	value !== null && Schema.is(TimeZoneSchema)(value) ? value : null;

type ProjectionPurpose = 'signIn' | 'refresh';

/**
 * Whether a refresh that was asked about a slot verified at `askedAt` came too late: the slot signed
 * out or was verified since, for instance by a sign-in in another tab, and what is stored is newer.
 */
const refreshIsOutdated = (slot: AuthSlotRecord | undefined, askedAt: string | null): boolean =>
	!slot || slot.sessionState === 'revoked' || slot.lastVerifiedAt !== askedAt;

/**
 * Marks the slot and its profile. An outdated `refresh` leaves them alone and returns `null`.
 */
const markSlotState = async (
	database: MaalDatabase,
	authSlotId: AuthSlotId,
	state: 'stale' | 'reauthRequired',
	purpose: ProjectionPurpose,
	askedAt: string | null
): Promise<AuthProjectionOutcome | null> => {
	let profileId: string | null = null;
	let outdated = false;
	await database.transaction('rw', database.profiles, database.authSlots, async () => {
		const slot = await database.authSlots.get(authSlotId);
		outdated = purpose === 'refresh' && refreshIsOutdated(slot, askedAt);
		if (outdated) return;
		if (!slot) return;
		profileId = slot.profileId;
		await database.authSlots.update(authSlotId, {
			sessionState: state === 'stale' ? 'reauthRequired' : state,
			nextRetryAt: null
		});
		await database.profiles.update(slot.profileId, { authState: state });
	});
	return outdated ? null : { state, profileId, authSlotId };
};

/**
 * Writes a verified slot to this device. A `signIn` creates the profile when needed and opens it. A
 * `refresh` only updates the profile the slot still belongs to, so an answer that arrives after a
 * switch or a sign-out never changes which profile is open; `null` means the slot was gone.
 */
const upsertAuthenticatedSlot = async (
	database: MaalDatabase,
	metadata: Extract<AuthSlotMetadataType, { status: 'authenticated' }>,
	options: { readonly locale: string; readonly timezone: string | null; readonly now: string },
	purpose: ProjectionPurpose,
	askedAt: string | null,
	/** The memberships that had ended on this device before the server was asked. */
	endedBefore: ReadonlySet<string>
): Promise<AuthProjectionOutcome | null> => {
	const now = Schema.decodeUnknownSync(UtcInstantSchema)(options.now);
	let projectedProfileId = '';

	await database.transaction('rw', database.tables, async () => {
		const [slot, profileForUser, profiles, slots] = await Promise.all([
			database.authSlots.get(metadata.authSlotId),
			database.profiles.where('workosUserId').equals(metadata.workosUserId).first(),
			database.profiles.toArray(),
			database.authSlots.toArray()
		]);

		if (slot && slot.workosUserId !== metadata.workosUserId) {
			throw new AuthSlotProjectionIdentityMismatch({
				authSlotId: metadata.authSlotId,
				expectedUserId: slot.workosUserId,
				actualUserId: metadata.workosUserId
			});
		}

		const profileForSlot = slot ? await database.profiles.get(slot.profileId) : null;
		if (purpose === 'refresh' && (!profileForSlot || refreshIsOutdated(slot, askedAt))) return;
		const existing = profileForSlot ?? profileForUser ?? null;
		const slotByProfile = new Map(slots.map((record) => [record.profileId, record]));
		const priorSlot = existing ? slotByProfile.get(existing.profileId) : undefined;
		assertAuthSlotCapacity(
			retainedAuthSlots(
				profiles.map((profile) => ({
					profile,
					slot: slotByProfile.get(profile.profileId) ?? null
				}))
			),
			priorSlot && isAuthSlotId(priorSlot.authSlotId) ? priorSlot.authSlotId : undefined
		);
		const profileId = existing?.profileId ?? uuidv7();
		projectedProfileId = profileId;
		const pinReset =
			metadata.freshAuthentication === true &&
			metadata.pinResetNonce !== undefined &&
			(await database.uiState.get(pinResetKey(profileId)))?.value === metadata.pinResetNonce;

		const profile = Schema.decodeUnknownSync(ProfileSchema)({
			profileId,
			workosUserId: metadata.workosUserId,
			displayName: displayNameFor(metadata),
			email: metadata.email,
			profilePictureUrl: metadata.profilePictureUrl,
			locale: existing?.locale ?? safeLocale(options.locale),
			timezone: existing?.timezone ?? safeTimeZone(options.timezone),
			pinSalt: pinReset ? null : (existing?.pinSalt ?? null),
			pinVerifier: pinReset ? null : (existing?.pinVerifier ?? null),
			lockPolicy: pinReset ? 'none' : (existing?.lockPolicy ?? 'none'),
			lastUsedAt: purpose === 'refresh' && existing ? existing.lastUsedAt : now,
			authState: 'authenticated'
		}) satisfies Profile;

		if (priorSlot && priorSlot.authSlotId !== metadata.authSlotId) {
			await database.authSlots.delete(priorSlot.authSlotId);
		}
		// Work queued while signed out or under the earlier slot uploads with the new slot.
		const queuedSlotIds = new Set([signedOutAuthSlotId(profileId), priorSlot?.authSlotId]);
		await database.outbox
			.filter((row) => queuedSlotIds.has(row.authSlotId) && row.status !== 'acknowledged')
			.modify({ authSlotId: metadata.authSlotId });
		await database.profiles.put(profile);
		// A removal that completed while the server answered wins over that answer.
		const endedNow = await endedMembershipIds(database);
		const discovered = (metadata.households ?? []).filter(
			({ membership: { membershipId } }) =>
				!endedNow.has(membershipId) || endedBefore.has(membershipId)
		);
		await database.authSlots.put({
			authSlotId: metadata.authSlotId,
			profileId,
			workosUserId: metadata.workosUserId,
			sessionState: 'authenticated',
			featureFlags: metadata.featureFlags ?? [],
			planGrants: Object.fromEntries(
				discovered.flatMap(({ household, planGrant }) =>
					planGrant ? [[household.householdId, planGrant]] : []
				)
			),
			lastRefreshedAt: metadata.verifiedAt,
			lastVerifiedAt: metadata.verifiedAt,
			nextRetryAt: null,
			retryCount: 0
		});
		await database.userAttributions.put({
			workosUserId: metadata.workosUserId,
			displayName: profile.displayName,
			profilePictureUrl: profile.profilePictureUrl
		});
		if (discovered.length > 0) {
			await separateSnapshots(
				database,
				discovered.map(({ membership }) => membership)
			);
			// A household with unsent local edits keeps them; sync reconciles it later.
			const editedHouseholdIds = new Set(
				(
					await database.outbox
						.where('aggregateId')
						.anyOf(discovered.map(({ household }) => household.householdId))
						.filter(({ status }) => status !== 'acknowledged' && status !== 'rejected')
						.toArray()
				).map(({ aggregateId }) => aggregateId)
			);
			await database.households.bulkPut(
				discovered
					.map(({ household }) => household)
					.filter(({ householdId }) => !editedHouseholdIds.has(householdId))
			);
			await database.memberships.bulkPut(discovered.map(({ membership }) => membership));
			await database.billingCapabilities.bulkPut(discovered.map(({ capability }) => capability));
		}
		// An account being deleted lists no households, but restoring it brings them all back.
		if (metadata.households && !metadata.accountDeletion) {
			// The Worker lists every current membership, so one it left out has ended. A household
			// created or joined on this device after the Worker answered is newer than its list.
			const current = new Set(discovered.map(({ household }) => household.householdId));
			const ended = await database.memberships
				.where('[workosUserId+status]')
				.equals([metadata.workosUserId, 'active'])
				.filter(
					(row) =>
						row.source === 'workos' &&
						!current.has(row.householdId) &&
						row.lastVerifiedAt <= metadata.verifiedAt
				)
				.toArray();
			for (const { householdId } of ended) {
				await detachHouseholdSnapshot(database, {
					profileId,
					householdId,
					denialCode: 'workos_membership_missing',
					detachedAt: metadata.verifiedAt as `${string}Z`
				});
			}
		}
		if (pinReset) await database.uiState.delete(pinResetKey(profileId));
		const uiState: UiStateRecord[] = [
			{
				key: profileLockKey(profileId),
				value:
					metadata.freshAuthentication !== true &&
					(await database.uiState.get(profileLockKey(profileId)))?.value === true
			}
		];
		if (purpose === 'signIn') uiState.push({ key: 'activeProfileId', value: profileId });
		if (discovered.length > 0 && !(await database.uiState.get(activeHouseholdKey(profileId)))) {
			uiState.push({
				key: activeHouseholdKey(profileId),
				value: discovered[0]!.household.householdId
			});
		}
		await database.uiState.bulkPut(uiState);
		// Signing in to an account that is being deleted only offers to restore it.
		if (metadata.accountDeletion) {
			await markProfileReauthRequired(database, metadata.authSlotId, {
				accountRecoverableUntil: metadata.accountDeletion.recoverableUntil
			});
		}
	});

	return projectedProfileId
		? {
				state: 'authenticated',
				profileId: projectedProfileId,
				authSlotId: metadata.authSlotId
			}
		: null;
};

interface ProjectionOptions {
	readonly fetcher?: Fetch;
	readonly locale?: string;
	readonly timezone?: string | null;
	readonly now?: string;
}

export const projectAuthCallback = async (
	database: MaalDatabase,
	marker: AuthCallbackMarker,
	options: ProjectionOptions = {}
): Promise<AuthProjectionOutcome> => {
	const outcome = await projectAuthSlot(database, marker.authSlotId, options, 'signIn');
	if (!outcome) throw new AuthSlotMetadataInvalid({ authSlotId: marker.authSlotId });
	return outcome;
};

/**
 * Re-reads the active profile's slot once it opens (PIN entry, switching or launch), so household,
 * role and plan changes made elsewhere, such as a WorkOS grant, reach this device without a new
 * sign-in. A profile marked for sign-in is asked too, because its session may still renew. Being
 * offline or a server error leaves the profile as it is; a refused session marks it for sign-in.
 * Returns `null` when there is nothing to refresh.
 */
export const refreshActiveProfileSlot = async (
	database: MaalDatabase,
	options: ProjectionOptions = {}
): Promise<AuthProjectionOutcome | null> => {
	if (await readLockedActiveProfile(database)) return null;
	const profile = await readActiveProfile(database);
	if (!profile || profile.authState === 'signedOut') return null;
	const slot = await database.authSlots.where('profileId').equals(profile.profileId).first();
	if (!slot || slot.sessionState === 'revoked' || !isAuthSlotId(slot.authSlotId)) return null;
	const { authSlotId } = slot;
	const refresh = () => projectAuthSlot(database, authSlotId, options, 'refresh');
	// The Worker may renew the session, and a renewal token works once. Two tabs that reopen together
	// take turns, so the second sends the cookie the first one received.
	return globalThis.navigator?.locks
		? globalThis.navigator.locks.request(`maal-auth-slot:${authSlotId}`, refresh)
		: refresh();
};

/** A `signIn` that cannot be verified marks the profile `stale`; a `refresh` leaves it as it was. */
const projectAuthSlot = async (
	database: MaalDatabase,
	authSlotId: AuthSlotId,
	options: ProjectionOptions,
	purpose: ProjectionPurpose
): Promise<AuthProjectionOutcome | null> => {
	const askedAt = (await database.authSlots.get(authSlotId))?.lastVerifiedAt ?? null;
	const mark = (state: 'stale' | 'reauthRequired') =>
		markSlotState(database, authSlotId, state, purpose, askedAt);
	const markUnavailable = async () => {
		if (purpose === 'signIn') await mark('stale');
	};
	const fetcher = options.fetcher ?? globalThis.fetch;
	const endedBefore = await endedMembershipIds(database);
	let response: Response;
	try {
		response = await fetcher(`/api/auth-slots/${encodeURIComponent(authSlotId)}/`, {
			method: 'GET',
			credentials: 'same-origin',
			cache: 'no-store',
			headers: { accept: 'application/json' }
		});
	} catch {
		await markUnavailable();
		throw new AuthSlotMetadataUnavailable({ authSlotId, status: null });
	}

	if (!response.ok) {
		if (response.status === 401 || response.status === 403) {
			await mark('reauthRequired');
		} else {
			await markUnavailable();
		}
		throw new AuthSlotMetadataUnavailable({ authSlotId, status: response.status });
	}

	let metadata: AuthSlotMetadataType;
	try {
		metadata = Schema.decodeUnknownSync(AuthSlotMetadata)(await response.json());
	} catch {
		await markUnavailable();
		throw new AuthSlotMetadataInvalid({ authSlotId });
	}
	if (metadata.authSlotId !== authSlotId) {
		await markUnavailable();
		throw new AuthSlotMetadataInvalid({ authSlotId });
	}

	if (metadata.status === 'stale' && purpose === 'refresh') {
		throw new AuthSlotMetadataUnavailable({ authSlotId, status: response.status });
	}
	if (metadata.status !== 'authenticated') {
		return mark(metadata.status);
	}

	try {
		return await upsertAuthenticatedSlot(
			database,
			metadata,
			{
				locale: options.locale ?? 'en-US',
				timezone: options.timezone ?? null,
				now: options.now ?? new Date().toISOString()
			},
			purpose,
			askedAt,
			endedBefore
		);
	} catch (cause) {
		if (cause instanceof AuthSlotProjectionIdentityMismatch) {
			await mark('reauthRequired');
		}
		if (cause instanceof AuthSlotCapacityExceeded) {
			// Revoke the ninth session, but retain its owner binding so reauthentication can be retried.
			await fetcher(`/api/auth-slots/${encodeURIComponent(authSlotId)}/?preserveIdentity=true`, {
				method: 'DELETE'
			});
		}
		throw cause;
	}
};
