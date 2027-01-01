import type { Table } from 'dexie';
import { Data, Schema } from 'effect';

import { createAuthSlotId, MAX_AUTHENTICATED_SLOTS } from '$lib/auth-slots/contracts.js';
import {
	DomainIdSchema,
	UtcInstantSchema,
	type UtcInstant
} from '$lib/domain/contracts/primitives.js';
import { ProfileSchema, type Profile } from '$lib/domain/household/contracts.js';
import { StoredMealSchema, isRecipeFollowingMeal } from '$lib/domain/meals/schema.js';
import type { CatalogRow } from '$lib/domain/taxonomy/schema.js';
import { removeUnusedPictures, waitingPhotoKey } from '$lib/client/pictures/store.js';
import { PHOTO_CACHE } from '$lib/pwa/photo-cache.js';

import { catalogIdsInUse } from './catalog-usage.js';
import type { MaalDatabase } from './database.js';
import { decodeRows, isDeletedRow } from './decode-rows.js';
import { forgetUnfinishedOf } from './unfinished.js';

const ACTIVE_PROFILE_KEY = 'activeProfileId';
export const profileLockKey = (profileId: string) => `profileLock:${profileId}`;
export const activeHouseholdKey = (profileId: string) => `activeHouseholdId:${profileId}`;
const RECIPE_NUMBERS_PREFIX = 'recipeNumbers:';
/** Holds the numbers the menu starts with: see `recallRecipeStatistics`. */
export const recipeNumbersKey = (profileId: string, householdId: string) =>
	`${RECIPE_NUMBERS_PREFIX}${profileId}:${householdId}`;
/** Call it when the profile or household with this ID leaves the device. */
export const forgetRecipeNumbers = async (database: MaalDatabase, id: string): Promise<void> => {
	await database.uiState
		.where('key')
		.startsWith(RECIPE_NUMBERS_PREFIX)
		.filter(({ key }) => key.split(':').includes(id))
		.delete();
};
/** Binds "Forgot PIN" to the fresh sign-in that may clear this profile's PIN. */
export const pinResetKey = (profileId: string) => `pinReset:${profileId}`;
/** Outbox owner for work a profile queues while it has no slot; rebound on its next sign-in. */
export const signedOutAuthSlotId = (profileId: string) => `signed-out:${profileId}`;

const PIN_ITERATIONS = 310_000;
const PIN_PATTERN = /^\d{4,8}$/;

export class LocalProfileMissing extends Data.TaggedError('LocalProfileMissing')<{
	readonly profileId: string;
}> {}

export class LocalProfileCapacityExceeded extends Data.TaggedError('LocalProfileCapacityExceeded')<{
	readonly maximum: typeof MAX_AUTHENTICATED_SLOTS;
}> {}

export class ProfilePinRequired extends Data.TaggedError('ProfilePinRequired')<{
	readonly profileId: string;
}> {}

export class ProfilePinInvalid extends Data.TaggedError('ProfilePinInvalid')<{
	readonly profileId: string;
}> {}

export class ProfilePinFormatInvalid extends Data.TaggedError('ProfilePinFormatInvalid')<
	Record<never, never>
> {}

const base64Url = (bytes: Uint8Array): string => {
	let binary = '';
	for (const byte of bytes) binary += String.fromCharCode(byte);
	return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
};

const decodeBase64Url = (value: string): Uint8Array<ArrayBuffer> => {
	const normalized = value
		.replaceAll('-', '+')
		.replaceAll('_', '/')
		.padEnd(Math.ceil(value.length / 4) * 4, '=');
	return new Uint8Array(
		Uint8Array.from(atob(normalized), (character) => character.charCodeAt(0)).buffer
	);
};

const derivePinVerifier = async (pin: string, salt: Uint8Array<ArrayBuffer>): Promise<string> => {
	const key = await crypto.subtle.importKey(
		'raw',
		new TextEncoder().encode(pin),
		{ name: 'PBKDF2' },
		false,
		['deriveBits']
	);
	const bits = await crypto.subtle.deriveBits(
		{ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: PIN_ITERATIONS },
		key,
		256
	);
	return base64Url(new Uint8Array(bits));
};

const equalVerifier = (left: string, right: string): boolean => {
	if (left.length !== right.length) return false;
	let difference = 0;
	for (let index = 0; index < left.length; index += 1) {
		difference |= left.charCodeAt(index) ^ right.charCodeAt(index);
	}
	return difference === 0;
};

const nowUtc = (): `${string}Z` => new Date().toISOString() as `${string}Z`;

export const addOrUpdateLocalProfile = async (
	database: MaalDatabase,
	profile: Profile
): Promise<void> => {
	const decoded = Schema.decodeUnknownSync(ProfileSchema)(profile);
	const existing = await database.profiles.get(decoded.profileId);
	if (!existing && decoded.authState === 'authenticated') {
		const authenticated = await database.profiles
			.where('authState')
			.anyOf('authenticated', 'stale')
			.count();
		if (authenticated >= MAX_AUTHENTICATED_SLOTS) {
			throw new LocalProfileCapacityExceeded({ maximum: MAX_AUTHENTICATED_SLOTS });
		}
	}
	await database.profiles.put(decoded);
};

const verifyProfilePin = async (profile: Profile, pin: string | undefined): Promise<void> => {
	if (!pin) throw new ProfilePinRequired({ profileId: profile.profileId });
	if (!PIN_PATTERN.test(pin) || !profile.pinSalt || !profile.pinVerifier) {
		throw new ProfilePinInvalid({ profileId: profile.profileId });
	}
	const candidate = await derivePinVerifier(pin, decodeBase64Url(profile.pinSalt));
	if (!equalVerifier(candidate, profile.pinVerifier)) {
		throw new ProfilePinInvalid({ profileId: profile.profileId });
	}
};

/** Profiles that already have a PIN need `currentPin` to change it. */
export const setProfilePin = async (
	database: MaalDatabase,
	profileId: string,
	pin: string,
	currentPin?: string
): Promise<void> => {
	if (!PIN_PATTERN.test(pin)) throw new ProfilePinFormatInvalid();
	const profile = await database.profiles.get(profileId);
	if (!profile) throw new LocalProfileMissing({ profileId });
	if (profile.lockPolicy === 'pin') await verifyProfilePin(profile, currentPin);
	const salt = crypto.getRandomValues(new Uint8Array(16));
	const verifier = await derivePinVerifier(pin, salt);
	await database.transaction('rw', database.profiles, database.uiState, async () => {
		await database.profiles.update(profileId, {
			pinSalt: base64Url(salt),
			pinVerifier: verifier,
			lockPolicy: 'pin'
		});
		await database.uiState.put({ key: profileLockKey(profileId), value: false });
		await database.uiState.delete(pinResetKey(profileId));
	});
};

export const clearProfilePin = async (
	database: MaalDatabase,
	profileId: string,
	currentPin?: string
): Promise<void> => {
	const profile = await database.profiles.get(profileId);
	if (!profile) throw new LocalProfileMissing({ profileId });
	if (profile.lockPolicy === 'pin') await verifyProfilePin(profile, currentPin);
	await database.transaction('rw', database.profiles, database.uiState, async () => {
		await database.profiles.update(profileId, {
			pinSalt: null,
			pinVerifier: null,
			lockPolicy: 'none'
		});
		await database.uiState.bulkDelete([profileLockKey(profileId), pinResetKey(profileId)]);
	});
};

/** Marks a forgotten PIN for reset; call it right before sending the user to sign in. */
export const requestProfilePinReset = async (
	database: MaalDatabase,
	profileId: string
): Promise<string> => {
	const nonce = createAuthSlotId();
	await database.uiState.put({ key: pinResetKey(profileId), value: nonce });
	return nonce;
};

export const lockProfile = async (database: MaalDatabase, profileId: string): Promise<void> => {
	const profile = await database.profiles.get(profileId);
	if (!profile) throw new LocalProfileMissing({ profileId });
	if (profile.lockPolicy === 'pin') {
		await database.uiState.put({ key: profileLockKey(profileId), value: true });
	}
};

const assertProfileUnlocked = async (
	database: MaalDatabase,
	profile: Profile,
	pin: string | undefined
): Promise<void> => {
	if (profile.lockPolicy !== 'pin') return;
	const lock = await database.uiState.get(profileLockKey(profile.profileId));
	if (lock?.value !== true) return;
	await verifyProfilePin(profile, pin);
};

export const switchActiveProfile = async (
	database: MaalDatabase,
	profileId: string,
	pin?: string,
	now: `${string}Z` = nowUtc()
): Promise<Profile> => {
	const decodedNow = Schema.decodeUnknownSync(UtcInstantSchema)(now);
	const profile = await database.profiles.get(profileId);
	if (!profile) throw new LocalProfileMissing({ profileId });
	await assertProfileUnlocked(database, profile, pin);

	await database.transaction('rw', database.profiles, database.uiState, async () => {
		const currentId = (await database.uiState.get(ACTIVE_PROFILE_KEY))?.value;
		if (typeof currentId === 'string' && currentId !== profileId) {
			const current = await database.profiles.get(currentId);
			if (current?.lockPolicy === 'pin') {
				await database.uiState.put({ key: profileLockKey(currentId), value: true });
			}
		}
		await database.uiState.bulkPut([
			{ key: ACTIVE_PROFILE_KEY, value: profileId },
			{ key: profileLockKey(profileId), value: false }
		]);
		await database.profiles.update(profileId, { lastUsedAt: decodedNow });
		await database.uiState.delete(pinResetKey(profileId));
	});

	return { ...profile, lastUsedAt: decodedNow };
};

export const readActiveProfile = async (database: MaalDatabase): Promise<Profile | null> => {
	const profileId = (await database.uiState.get(ACTIVE_PROFILE_KEY))?.value;
	if (typeof profileId !== 'string') return null;
	return (await database.profiles.get(profileId)) ?? null;
};

/** The active profile while it sits behind its PIN, otherwise `null`. The app shell shows the lock screen for it. */
export const readLockedActiveProfile = async (database: MaalDatabase): Promise<Profile | null> => {
	const profile = await readActiveProfile(database);
	if (profile?.lockPolicy !== 'pin') return null;
	const lock = await database.uiState.get(profileLockKey(profile.profileId));
	return lock?.value === true ? profile : null;
};

/**
 * Called when the server rejects a slot's session. The slot's profile turns `reauthRequired` so the
 * switcher and settings offer Reauthenticate; local data stays usable (spec §4.1).
 *
 * Pass `verifiedAt`, the slot's `lastVerifiedAt` when the rejected request was sent, for an answer
 * that may arrive late. A slot verified since then has a newer session that this rejection says
 * nothing about: it stays, and the result is `false`.
 */
export const markProfileReauthRequired = async (
	database: MaalDatabase,
	authSlotId: string,
	refusal: {
		readonly verifiedAt?: string | null;
		/** Set when the server refused because the account is being deleted. */
		readonly accountRecoverableUntil?: UtcInstant | undefined;
	} = {}
): Promise<boolean> =>
	database.transaction('rw', database.profiles, database.authSlots, async () => {
		const { verifiedAt, accountRecoverableUntil } = refusal;
		const slot = await database.authSlots.get(authSlotId);
		if (!slot) return true;
		if (verifiedAt !== undefined && slot.lastVerifiedAt !== verifiedAt) return false;
		await database.authSlots.update(authSlotId, {
			sessionState: 'reauthRequired',
			...(accountRecoverableUntil ? { accountRecoverableUntil } : {})
		});
		await database.profiles.update(slot.profileId, { authState: 'reauthRequired' });
		return true;
	});

export const finalizeProfileSignOut = async (
	database: MaalDatabase,
	profileId: string
): Promise<void> => {
	const profile = await database.profiles.get(profileId);
	if (!profile) throw new LocalProfileMissing({ profileId });
	await database.transaction('rw', database.profiles, database.authSlots, async () => {
		await database.profiles.update(profileId, { authState: 'signedOut' });
		await database.authSlots
			.where('profileId')
			.equals(profileId)
			.modify({ sessionState: 'revoked' });
	});
};

export const catalogTables = (database: MaalDatabase) =>
	[
		database.units,
		database.unitAliases,
		database.foods,
		database.foodAliases,
		database.foodWeights
	] as readonly Table<CatalogRow, string>[];

/** Deletes what a household keeps to itself, when the household leaves this device. */
export const deleteHouseholdCatalogRows = async (
	database: MaalDatabase,
	householdId: string
): Promise<void> => {
	for (const table of catalogTables(database)) {
		await table.filter((row) => row.householdId === householdId).delete();
	}
};

/**
 * Deletes the catalog rows this person has in review, except those another record on this device
 * still uses: a household keeps the foods and names it uses after their submitter leaves. `null`
 * stands for the copies made for a household someone was removed from, which have no submitter. What a
 * household keeps to itself has none either, but it goes only with its household.
 */
export const deleteUnusedSubmissions = async (
	database: MaalDatabase,
	workosUserId: string | null
): Promise<void> => {
	const tables = await Promise.all(
		catalogTables(database).map(async (table) => ({ table, rows: await table.toArray() }))
	);
	const catalog = tables.flatMap(({ rows }) => rows);
	const isOwn = (row: CatalogRow) =>
		row.status === 'in_review' &&
		typeof row.householdId !== 'string' &&
		row.submittedByUserId === workosUserId;
	const records = await Promise.all(
		[
			database.recipes,
			database.recipeVersions,
			database.meals,
			database.userFoodPreferences,
			database.userFoodDisplayPreferences,
			database.userUnitDisplayPreferences,
			database.householdFoodDisplayPreferences,
			database.householdUnitDisplayPreferences
		].map((table) => table.toArray())
	);
	const used = catalogIdsInUse([records, catalog.filter((row) => !isOwn(row))], catalog);
	for (const { table, rows } of tables) {
		await table.bulkDelete(
			rows.filter((row) => isOwn(row) && !used.has(row.id)).map(({ id }) => id)
		);
	}
};

/**
 * Deletes the names, email addresses and picture links of people no profile on this device needs. A
 * profile needs those of its households' members and creators, and of whoever cooked or checked in there.
 */
const forgetPeople = async (database: MaalDatabase): Promise<void> => {
	const userIds = (await database.profiles.toArray()).map(({ workosUserId }) => workosUserId);
	const current = await database.memberships.filter(({ status }) => status !== 'revoked').toArray();
	const householdIds = new Set(
		current
			.filter(({ workosUserId }) => userIds.includes(workosUserId))
			.map(({ householdId }) => householdId)
	);
	const [households, meals] = await Promise.all([
		database.households.bulkGet([...householdIds]),
		database.meals
			.where('householdId')
			.anyOf([...householdIds])
			.toArray()
	]);
	const mealIds = new Set<unknown>(meals.map(({ id }) => id));
	const checkIns = await database.mealCheckIns
		.filter(({ mealId }) => mealIds.has(mealId))
		.toArray();
	const needed = new Set<unknown>([
		...userIds,
		...current
			.filter(({ householdId }) => householdIds.has(householdId))
			.map(({ workosUserId }) => workosUserId),
		...households.map((household) => household?.createdByUserId),
		...meals.map(({ plannedCookUserId }) => plannedCookUserId),
		...checkIns.map(({ reporterUserId }) => reporterUserId)
	]);
	await database.userAttributions.filter(({ workosUserId }) => !needed.has(workosUserId)).delete();
};

export interface RemoveProfileResult {
	readonly removedProfileId: string;
	readonly removedHouseholdIds: readonly string[];
	readonly retainedHouseholdIds: readonly string[];
}

export const removeProfileFromDevice = async (
	database: MaalDatabase,
	profileId: string
): Promise<RemoveProfileResult> => {
	const profile = await database.profiles.get(profileId);
	if (!profile) throw new LocalProfileMissing({ profileId });
	const slot = await database.authSlots.where('profileId').equals(profileId).first();
	const ownMemberships = await database.memberships
		.where('workosUserId')
		.equals(profile.workosUserId)
		.toArray();
	const otherProfiles = await database.profiles.where('profileId').notEqual(profileId).toArray();
	const otherUserIds = new Set(otherProfiles.map(({ workosUserId }) => workosUserId));
	const retainedHouseholdIds: string[] = [];
	const removedHouseholdIds: string[] = [];

	for (const membership of ownMemberships) {
		const memberships = await database.memberships
			.where('householdId')
			.equals(membership.householdId)
			.toArray();
		if (
			memberships.some(
				(candidate) => candidate.status !== 'revoked' && otherUserIds.has(candidate.workosUserId)
			)
		) {
			retainedHouseholdIds.push(membership.householdId);
		} else {
			removedHouseholdIds.push(membership.householdId);
		}
	}

	await database.transaction('rw', database.tables, async () => {
		const removedMealIds = new Set<string>();
		for (const householdId of removedHouseholdIds) {
			for (const meal of await database.meals.where('householdId').equals(householdId).toArray()) {
				removedMealIds.add(meal.id);
			}
		}

		// The versions of removed recipes that retained meals follow stay, so those meals keep
		// showing on this device, even offline or without sync (spec §4.3). A damaged meal
		// keeps its versions too, unless it is known to be deleted.
		const removedHouseholds = new Set(removedHouseholdIds);
		const ownRecipes = database.recipes.where('ownerUserId').equals(profile.workosUserId);
		const ownRecipeIds = await ownRecipes.primaryKeys();
		const retained = await database.meals
			.where('sourceRecipeId')
			.anyOf(ownRecipeIds)
			.filter((meal) => !removedHouseholds.has(meal.householdId ?? '') && !isDeletedRow(meal))
			.toArray();
		const { decoded, damaged } = decodeRows(StoredMealSchema, retained);
		const followedRecipeIds = new Set(
			[...decoded.filter(isRecipeFollowingMeal), ...damaged].map(({ sourceRecipeId }) =>
				String(sourceRecipeId)
			)
		);
		await ownRecipes.delete();
		await database.meta.bulkDelete(ownRecipeIds.map((id) => waitingPhotoKey(String(id))));
		await database.recipeVersions
			.where('recipeId')
			.anyOf(ownRecipeIds)
			.filter(({ recipeId }) => !followedRecipeIds.has(String(recipeId)))
			.delete();
		await database.mealCheckIns
			.filter(
				(checkIn) =>
					(typeof checkIn.mealId === 'string' && removedMealIds.has(checkIn.mealId)) ||
					(checkIn.mealId === null && checkIn.reporterUserId === profile.workosUserId)
			)
			.delete();
		for (const tableName of [
			'userFoodPreferences',
			'userFoodDisplayPreferences',
			'userUnitDisplayPreferences'
		] as const) {
			await database.table(tableName).where('workosUserId').equals(profile.workosUserId).delete();
		}
		await database.mcpKeySummaries.where('ownerUserId').equals(profile.workosUserId).delete();

		for (const householdId of removedHouseholdIds) {
			await database.households.delete(householdId);
			await database.memberships.where('householdId').equals(householdId).delete();
			await database.householdInvites.where('householdId').equals(householdId).delete();
			await database.householdAppliances.where('householdId').equals(householdId).delete();
			await database.meals.where('householdId').equals(householdId).delete();
			for (const tableName of [
				'householdFoodDisplayPreferences',
				'householdUnitDisplayPreferences'
			] as const) {
				await database.table(tableName).where('householdId').equals(householdId).delete();
			}
			await deleteHouseholdCatalogRows(database, householdId);
			await database.billingCapabilities.delete(householdId);
			await database.outbox.filter((mutation) => mutation.scopeId === householdId).delete();
			await database.syncScopes.filter((scope) => scope.scopeId === householdId).delete();
			await database.backfillCheckpoints
				.filter((checkpoint) => checkpoint.scopeId === householdId)
				.delete();
		}
		// A retained household still sees what this person submitted, so all of it stays.
		if (retainedHouseholdIds.length === 0) {
			await deleteUnusedSubmissions(database, profile.workosUserId);
		}
		await deleteUnusedSubmissions(database, null);

		await database.memberships.where('workosUserId').equals(profile.workosUserId).delete();
		// Sign-in rebinds earlier slots' work to the current slot, so these two IDs own all of it.
		const ownSlotIds = new Set([signedOutAuthSlotId(profileId), slot?.authSlotId]);
		await database.outbox.filter((mutation) => ownSlotIds.has(mutation.authSlotId)).delete();
		await database.outbox
			.filter(
				(mutation) => mutation.scopeKind === 'user' && mutation.scopeId === profile.workosUserId
			)
			.delete();
		await database.syncScopes
			.filter((scope) => scope.scopeKind === 'user' && scope.scopeId === profile.workosUserId)
			.delete();
		await database.backfillCheckpoints
			.filter(
				(checkpoint) =>
					checkpoint.scopeKind === 'user' && checkpoint.scopeId === profile.workosUserId
			)
			.delete();
		await database.authSlots.where('profileId').equals(profileId).delete();
		await database.profiles.delete(profileId);
		await forgetPeople(database);
		await database.uiState.bulkDelete([
			profileLockKey(profileId),
			activeHouseholdKey(profileId),
			pinResetKey(profileId)
		]);
		for (const id of [profileId, ...removedHouseholdIds]) {
			await forgetRecipeNumbers(database, id);
			await forgetUnfinishedOf(database, id);
		}

		const activeProfile = await database.uiState.get(ACTIVE_PROFILE_KEY);
		if (activeProfile?.value === profileId) {
			const replacement = await database.profiles.orderBy('lastUsedAt').last();
			if (replacement) {
				await database.uiState.put({ key: ACTIVE_PROFILE_KEY, value: replacement.profileId });
			} else {
				await database.uiState.delete(ACTIVE_PROFILE_KEY);
			}
		}
	});

	await removeUnusedPictures(database, new Date().toISOString());
	// Nothing says whose recipes these photos belong to. The ones others still see load again.
	await globalThis.caches?.delete(PHOTO_CACHE);

	return { removedProfileId: profileId, removedHouseholdIds, retainedHouseholdIds };
};

export const profileIdSchema = DomainIdSchema;
