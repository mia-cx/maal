import { Data, Schema } from 'effect';
import { uuidv7 } from 'uuidv7';

import { loadMealResolution } from '$lib/client/meals/resolution.js';
import { derivedId } from '$lib/domain/contracts/derived-id.js';
import { DomainIdSchema, UtcInstantSchema } from '$lib/domain/contracts/primitives.js';
import { GROCERY_STORES } from '$lib/domain/groceries/schema.js';
import {
	HouseholdAppliancePatchSchema,
	HouseholdApplianceSchema,
	HouseholdSchema,
	HouseholdSettingsPatchSchema,
	MembershipSchema,
	type Household,
	type HouseholdAppliancePatch,
	type HouseholdPermission,
	type HouseholdSettingsPatch,
	type Membership,
	type Profile
} from '$lib/domain/household/contracts.js';
import { requireCachedPermission } from '$lib/domain/household/permissions.js';

import { resolveMeal } from '$lib/domain/meals/recipe-following.js';
import { StoredMealSchema, isLiveMeal, isRecipeFollowingMeal } from '$lib/domain/meals/schema.js';
import * as m from '$lib/paraglide/messages.js';

import { catalogIdsInUse, collectCatalogIds, showsInHousehold } from './catalog-usage.js';
import { executeLocalCommand } from './commands.js';
import type { MaalDatabase } from './database.js';
import { decodeRows, isDeletedRow } from './decode-rows.js';
import {
	activeHouseholdKey,
	forgetRecipeNumbers,
	catalogTables,
	deleteHouseholdCatalogRows,
	deleteUnusedSubmissions,
	LocalProfileMissing
} from './profiles.js';
import { forgetUnfinishedOf } from './unfinished.js';

export class LocalHouseholdMissing extends Data.TaggedError('LocalHouseholdMissing')<{
	readonly householdId: string;
}> {}

export class DetachedSnapshotRequired extends Data.TaggedError('DetachedSnapshotRequired')<{
	readonly householdId: string;
	readonly profileId: string;
}> {}

export class LocalOnlyHouseholdRequired extends Data.TaggedError('LocalOnlyHouseholdRequired')<{
	readonly householdId: string;
}> {}

const nowUtc = (): `${string}Z` => new Date().toISOString() as `${string}Z`;

const actorContext = async (
	database: MaalDatabase,
	profileId: string,
	householdId: string,
	permission: HouseholdPermission
): Promise<{
	profile: Profile;
	membership: Membership;
	authSlotId: string;
	originDeviceId: string;
}> => {
	const profile = await database.profiles.get(profileId);
	if (!profile) throw new LocalProfileMissing({ profileId });
	const membershipRecord = await database.memberships
		.where('[householdId+workosUserId]')
		.equals([householdId, profile.workosUserId])
		.first();
	const membership = membershipRecord
		? Schema.decodeUnknownSync(MembershipSchema)(membershipRecord)
		: undefined;
	requireCachedPermission(membership, householdId, permission);
	const slot = await database.authSlots.where('profileId').equals(profileId).first();
	const device = await database.meta.get('deviceId');
	return {
		profile,
		membership: membership as Membership,
		authSlotId: slot?.authSlotId ?? `signed-out:${profileId}`,
		originDeviceId: Schema.decodeUnknownSync(DomainIdSchema)(device?.value)
	};
};

export interface ProfileHouseholdView {
	readonly household: Household;
	readonly membership: Membership;
	readonly detached: boolean;
}

export const listHouseholdsForProfile = async (
	database: MaalDatabase,
	profileId: string
): Promise<readonly ProfileHouseholdView[]> => {
	const profile = await database.profiles.get(profileId);
	if (!profile) throw new LocalProfileMissing({ profileId });
	const memberships = await database.memberships
		.where('workosUserId')
		.equals(profile.workosUserId)
		.filter(({ status }) => status !== 'revoked')
		.toArray();
	const views: ProfileHouseholdView[] = [];
	for (const candidate of memberships) {
		const household = await database.households.get(candidate.householdId);
		if (!household || household.deletionState === 'purged') continue;
		views.push({
			household: Schema.decodeUnknownSync(HouseholdSchema)(household),
			membership: Schema.decodeUnknownSync(MembershipSchema)(candidate),
			detached: candidate.status === 'detached'
		});
	}
	return views.sort((left, right) => left.household.name.localeCompare(right.household.name));
};

export const setActiveHousehold = async (
	database: MaalDatabase,
	profileId: string,
	householdId: string
): Promise<void> => {
	const views = await listHouseholdsForProfile(database, profileId);
	if (!views.some(({ household }) => household.householdId === householdId)) {
		throw new LocalHouseholdMissing({ householdId });
	}
	await database.uiState.put({ key: activeHouseholdKey(profileId), value: householdId });
};

export const updateHouseholdSettings = async (
	database: MaalDatabase,
	input: {
		profileId: string;
		householdId: string;
		patch: HouseholdSettingsPatch;
		occurredAt?: `${string}Z`;
	}
): Promise<Household> => {
	const patch = Schema.decodeUnknownSync(HouseholdSettingsPatchSchema)(input.patch);
	const household = await database.households.get(input.householdId);
	if (!household) throw new LocalHouseholdMissing({ householdId: input.householdId });
	const actor = await actorContext(
		database,
		input.profileId,
		input.householdId,
		'households:write'
	);
	const result = await executeLocalCommand(database, {
		authSlotId: actor.authSlotId,
		scopeKind: 'household',
		scopeId: input.householdId,
		entityKind: 'household',
		aggregateId: input.householdId,
		conflictGroup: 'settings',
		operation: 'upsert',
		originDeviceId: actor.originDeviceId,
		occurredAt: input.occurredAt,
		payload: patch,
		payloadSchema: HouseholdSettingsPatchSchema,
		writes: [
			{
				store: 'households',
				aggregateId: input.householdId,
				identity: { householdId: input.householdId },
				conflictGroups: ['settings'],
				schema: HouseholdSchema,
				update: (current) => ({ ...(current as Household), ...patch })
			}
		]
	});
	return result.aggregates[0] as Household;
};

const ApplianceCommandPayloadSchema = Schema.Struct({
	householdId: Schema.String,
	appliances: Schema.Array(HouseholdAppliancePatchSchema)
});

export const updateHouseholdAppliances = async (
	database: MaalDatabase,
	input: {
		profileId: string;
		householdId: string;
		appliances: readonly HouseholdAppliancePatch[];
		occurredAt?: `${string}Z`;
	}
): Promise<readonly unknown[]> => {
	const appliances = Schema.decodeUnknownSync(Schema.Array(HouseholdAppliancePatchSchema))(
		input.appliances
	);
	if (!(await database.households.get(input.householdId))) {
		throw new LocalHouseholdMissing({ householdId: input.householdId });
	}
	const actor = await actorContext(
		database,
		input.profileId,
		input.householdId,
		'households:write'
	);
	if (appliances.length === 0) return [];
	const mutationIds = appliances.map(() => uuidv7());
	return (
		await executeLocalCommand(database, {
			authSlotId: actor.authSlotId,
			scopeKind: 'household',
			scopeId: input.householdId,
			entityKind: 'householdAppliance',
			aggregateId: appliances[0]!.id,
			conflictGroup: 'row',
			operation: 'upsert',
			originDeviceId: actor.originDeviceId,
			occurredAt: input.occurredAt,
			mutationId: mutationIds[0],
			additionalMutations: appliances.slice(1).map((appliance, index) => ({
				mutationId: mutationIds[index + 1]!,
				entityKind: 'householdAppliance',
				aggregateId: appliance.id,
				conflictGroup: 'row',
				operation: 'upsert' as const
			})),
			payload: { householdId: input.householdId, appliances },
			payloadSchema: ApplianceCommandPayloadSchema,
			writes: appliances.map((appliance, index) => ({
				store: 'householdAppliances' as const,
				aggregateId: appliance.id,
				mutationId: mutationIds[index],
				identity: { id: appliance.id, householdId: input.householdId },
				conflictGroups: ['row'],
				schema: HouseholdApplianceSchema,
				update: (current: unknown) => ({
					...(current as Record<string, unknown> | undefined),
					...appliance,
					householdId: input.householdId,
					deletedAt: null
				})
			}))
		})
	).aggregates;
};

const localUserIds = async (database: MaalDatabase): Promise<Set<string>> =>
	new Set((await database.profiles.toArray()).map(({ workosUserId }) => workosUserId));

/** Whether someone with a profile on this device is still a member, so the household can change here. */
const hasActiveLocalMember = async (
	database: MaalDatabase,
	householdId: string
): Promise<boolean> => {
	const localUsers = await localUserIds(database);
	const member = await database.memberships
		.where('householdId')
		.equals(householdId)
		.filter(({ status, workosUserId }) => status === 'active' && localUsers.has(workosUserId))
		.first();
	return member !== undefined;
};

/**
 * Turns a household's live recipe-following meals into meal copies of the versions they show, on
 * this device only, once `leaverUserId`'s membership here has ended (spec §4.3). A household
 * follows only its current members' recipes, so the meals of the leaver's recipes copy. Once no
 * local profile is an active member, the household is a detached snapshot that never syncs again,
 * so every one of its following meals copies. The Worker copies the same meals for the remaining
 * members. A damaged meal, or one whose version a damaged record may decide, stays as it is.
 */
const copyMealsOnDeparture = async (
	database: MaalDatabase,
	householdId: string,
	leaverUserId: string
): Promise<void> => {
	const detached = !(await hasActiveLocalMember(database, householdId));
	const following = decodeRows(
		StoredMealSchema,
		await database.meals
			.where('householdId')
			.equals(householdId)
			.filter(({ followsRecipe }) => followsRecipe === true)
			.toArray()
	)
		.decoded.filter(isLiveMeal)
		.filter(isRecipeFollowingMeal);
	const { contextOf } = await loadMealResolution(database, following);
	const copies = following.flatMap((meal) => {
		const context = contextOf(meal);
		if (!context.complete) return [];
		if (!detached && !context.versions.some(({ ownerUserId }) => ownerUserId === leaverUserId)) {
			return [];
		}
		const copy = resolveMeal(meal, context);
		return copy === null ? [] : [copy];
	});
	if (copies.length > 0) await database.meals.bulkPut(copies);
};

/** The ID of the copy that `workosUserId` keeps of a household they were removed from. */
const snapshotIdOf = (householdId: string, workosUserId: string): string =>
	derivedId('household-snapshot', householdId, workosUserId);

/** Points this person's profile at another household, when `from` is the one it has open. */
const moveActiveHousehold = async (
	database: MaalDatabase,
	workosUserId: string,
	from: string,
	to: string
): Promise<void> => {
	const profiles = await database.profiles.where('workosUserId').equals(workosUserId).toArray();
	await database.uiState
		.where('key')
		.anyOf(profiles.map(({ profileId }) => activeHouseholdKey(profileId)))
		.filter(({ value }) => value === from)
		.modify({ value: to });
};

/** Deletes the copy this person kept of the household, if there is one. */
const discardSnapshot = async (
	database: MaalDatabase,
	householdId: string,
	workosUserId: string
): Promise<void> => {
	const snapshotId = snapshotIdOf(householdId, workosUserId);
	if (!(await database.households.get(snapshotId))) return;
	await moveActiveHousehold(database, workosUserId, snapshotId, householdId);
	await deleteHouseholdRows(database, snapshotId);
};

/**
 * Gives someone whose membership ended their own copy of the household as it is now, and points
 * their detached membership at it. The household itself stays with its members.
 */
const freezeSnapshot = async (
	database: MaalDatabase,
	householdId: string,
	workosUserId: string
): Promise<void> => {
	await discardSnapshot(database, householdId, workosUserId);
	const household = await database.households.get(householdId);
	if (!household) return;
	const snapshotId = snapshotIdOf(householdId, workosUserId);
	await copyHouseholdContent(database, householdId, snapshotId, workosUserId);
	await database.households.add({ ...household, householdId: snapshotId, localOnly: true });
	await database.memberships
		.where('[householdId+workosUserId]')
		.equals([householdId, workosUserId])
		.modify({ householdId: snapshotId });
	await moveActiveHousehold(database, workosUserId, householdId, snapshotId);
};

/**
 * Ends someone's membership on this device (spec §4.3). While another local profile is an active
 * member, the person gets their own frozen copy, because that member keeps changing the household.
 * Without one nothing changes it anymore, so it is their snapshot as it is. Does nothing when the
 * membership ended before. Call it inside a transaction over every table.
 */
export const endLocalMembership = async (
	database: MaalDatabase,
	input: {
		householdId: string;
		workosUserId: string;
		denialCode: string;
		detachedAt: string;
	}
): Promise<void> => {
	const { householdId, workosUserId, denialCode, detachedAt } = input;
	const membership = await database.memberships
		.where('[householdId+workosUserId]')
		.equals([householdId, workosUserId])
		.first();
	if (!membership) return;
	if (membership.status !== 'detached') {
		await database.memberships.update(membership.membershipId, {
			status: 'detached',
			detachedAt,
			denialCode,
			updatedAt: detachedAt
		});
		await copyMealsOnDeparture(database, householdId, workosUserId);
	}
	if (await hasActiveLocalMember(database, householdId)) {
		await freezeSnapshot(database, householdId, workosUserId);
	}
};

/** The memberships that ended on this device, by ID. */
export const endedMembershipIds = async (database: MaalDatabase): Promise<ReadonlySet<string>> =>
	new Set(await database.memberships.filter(({ status }) => status === 'detached').primaryKeys());

/**
 * Call this before storing households and `memberships` the server confirmed, inside a transaction
 * over every table. Someone who is a member again sees the live household, so the copy they kept
 * goes, and so does their earlier membership, which had another ID. Someone who was removed while no
 * member used this device still has the live rows as their snapshot, so they get their own copy
 * before those rows change again. Those rows were frozen when they left, so the household loses its
 * sync cursor: the next sync fetches everything again and keeps only edits that were never sent.
 */
export const separateSnapshots = async (
	database: MaalDatabase,
	memberships: readonly Membership[]
): Promise<void> => {
	const localUsers = await localUserIds(database);
	const arriving = memberships.filter(
		({ status, workosUserId }) => status === 'active' && localUsers.has(workosUserId)
	);
	for (const { householdId, workosUserId, membershipId } of arriving) {
		if (!(await hasActiveLocalMember(database, householdId))) {
			await database.syncScopes.update(['household', householdId], { cursor: null });
		}
		await discardSnapshot(database, householdId, workosUserId);
		await database.memberships
			.where('[householdId+workosUserId]')
			.equals([householdId, workosUserId])
			.filter((earlier) => earlier.membershipId !== membershipId)
			.delete();
		const returning = new Set(
			arriving.filter((other) => other.householdId === householdId).map((row) => row.workosUserId)
		);
		const removed = await database.memberships
			.where('householdId')
			.equals(householdId)
			.filter((row) => row.status === 'detached' && !returning.has(row.workosUserId))
			.toArray();
		for (const row of removed) await freezeSnapshot(database, householdId, row.workosUserId);
	}
};

export const detachHouseholdSnapshot = async (
	database: MaalDatabase,
	input: {
		profileId: string;
		householdId: string;
		denialCode: string;
		detachedAt?: `${string}Z`;
	}
): Promise<void> => {
	const profile = await database.profiles.get(input.profileId);
	if (!profile) throw new LocalProfileMissing({ profileId: input.profileId });
	const slot = await database.authSlots.where('profileId').equals(input.profileId).first();
	const detachedAt = Schema.decodeUnknownSync(UtcInstantSchema)(input.detachedAt ?? nowUtc());
	const ownSlotIds = new Set([slot?.authSlotId, `signed-out:${input.profileId}`]);

	await database.transaction('rw', database.tables, async () => {
		await endLocalMembership(database, {
			householdId: input.householdId,
			workosUserId: profile.workosUserId,
			denialCode: input.denialCode,
			detachedAt
		});
		await database.outbox
			.filter(
				(mutation) =>
					mutation.scopeKind === 'household' &&
					mutation.scopeId === input.householdId &&
					ownSlotIds.has(mutation.authSlotId) &&
					mutation.status !== 'acknowledged'
			)
			.modify({ status: 'quarantined' });
		// The scope/lease is shared by local profiles; another active member can still sync it.
		if (await hasActiveLocalMember(database, input.householdId)) return;
		await database.syncScopes
			.filter((scope) => scope.scopeKind === 'household' && scope.scopeId === input.householdId)
			.modify({
				state: 'blocked',
				leaseOwner: null,
				leaseExpiresAt: null,
				lastErrorCode: input.denialCode
			});
	});
};

/**
 * Ends the memberships in `known` whose people the server no longer lists for the household. A
 * profile on this device keeps a detached snapshot. `known` is what the device held before it asked,
 * so a membership that started since then stays.
 */
export const endAbsentMemberships = async (
	database: MaalDatabase,
	known: readonly Membership[],
	memberUserIds: ReadonlySet<string>,
	endedAt: `${string}Z`
): Promise<void> => {
	for (const membership of known) {
		if (
			membership.source !== 'workos' ||
			membership.status !== 'active' ||
			memberUserIds.has(membership.workosUserId)
		) {
			continue;
		}
		const localProfile = await database.profiles
			.where('workosUserId')
			.equals(membership.workosUserId)
			.first();
		if (localProfile) {
			await detachHouseholdSnapshot(database, {
				profileId: localProfile.profileId,
				householdId: membership.householdId,
				denialCode: 'workos_membership_missing',
				detachedAt: endedAt
			});
		} else {
			await database.memberships.update(membership.membershipId, {
				status: 'revoked',
				updatedAt: endedAt,
				denialCode: 'workos_membership_missing'
			});
		}
	}
};

const householdScopedStores = [
	...GROCERY_STORES,
	'householdFoodDisplayPreferences',
	'householdUnitDisplayPreferences'
] as const;

/** Deletes a household and everything scoped to it, inside a transaction over every table. */
const deleteHouseholdRows = async (database: MaalDatabase, householdId: string): Promise<void> => {
	const mealIds = new Set(
		(await database.meals.where('householdId').equals(householdId).primaryKeys()).map(String)
	);
	await database.mealCheckIns
		.filter((checkIn) => typeof checkIn.mealId === 'string' && mealIds.has(checkIn.mealId))
		.delete();
	await database.meals.where('householdId').equals(householdId).delete();
	await database.households.delete(householdId);
	await database.memberships.where('householdId').equals(householdId).delete();
	await database.householdInvites.where('householdId').equals(householdId).delete();
	await database.householdAppliances.where('householdId').equals(householdId).delete();
	for (const tableName of householdScopedStores) {
		await database.table(tableName).where('householdId').equals(householdId).delete();
	}
	await database.billingCapabilities.delete(householdId);
	await database.outbox.filter((mutation) => mutation.scopeId === householdId).delete();
	await database.syncScopes.filter((scope) => scope.scopeId === householdId).delete();
	await database.backfillCheckpoints
		.filter((checkpoint) => checkpoint.scopeId === householdId)
		.delete();
	await database.uiState
		.filter((entry) => entry.key.startsWith('activeHouseholdId:') && entry.value === householdId)
		.delete();
	await forgetRecipeNumbers(database, householdId);
	await forgetUnfinishedOf(database, householdId);
	await deleteHouseholdCatalogRows(database, householdId);
	await deleteUnusedSubmissions(database, null);
};

/**
 * Deletes a local-only household (created by import or fork, or kept after a removal) and everything
 * scoped to it from this device. Remote households go through billing-aware deletion instead and are
 * refused here.
 */
export const deleteLocalHousehold = async (
	database: MaalDatabase,
	input: { profileId: string; householdId: string }
): Promise<void> => {
	const { householdId } = input;
	const household = await database.households.get(householdId);
	if (!household) throw new LocalHouseholdMissing({ householdId });
	if (!household.localOnly) throw new LocalOnlyHouseholdRequired({ householdId });
	const views = await listHouseholdsForProfile(database, input.profileId);
	// The copy someone kept after their removal is theirs alone, whatever their role was.
	if (!views.some((view) => view.detached && view.household.householdId === householdId)) {
		await actorContext(database, input.profileId, householdId, 'households:write');
	}
	await database.transaction('rw', database.tables, () =>
		deleteHouseholdRows(database, householdId)
	);
};

const collectIds = (value: unknown, ids: Set<string>): void => {
	if (Array.isArray(value)) {
		for (const item of value) collectIds(item, ids);
		return;
	}
	if (typeof value !== 'object' || value === null) return;
	const record = value as Record<string, unknown>;
	if (typeof record.id === 'string') ids.add(record.id);
	for (const nested of Object.values(record)) collectIds(nested, ids);
};

const remapValue = (value: unknown, idMap: ReadonlyMap<string, string>): unknown => {
	if (typeof value === 'string') return idMap.get(value) ?? value;
	if (Array.isArray(value)) return value.map((item) => remapValue(item, idMap));
	if (typeof value !== 'object' || value === null) return value;
	return Object.fromEntries(
		Object.entries(value).map(([key, nested]) => [key, remapValue(nested, idMap)])
	);
};

interface HouseholdCopyResult {
	readonly mealCount: number;
	/** Meals that are not in the copy because of damage. */
	readonly leftOutMealCount: number;
	readonly checkInCount: number;
}

export interface ForkDetachedSnapshotResult extends HouseholdCopyResult {
	readonly householdId: string;
}

/**
 * The catalog rows in review that a copy of the household `from` takes along, of those `records`
 * need. It always gets its own version of what the household keeps to itself. For a snapshot of
 * `frozenFor`, it also gets what another person submitted, because that person can still change it. A
 * row of the reader's own that leads to one of those is included too, or the records would still
 * reach the original through it. What another household keeps stays out: a line that uses it shows its
 * own words.
 */
const catalogToCopy = async (
	database: MaalDatabase,
	records: readonly unknown[],
	from: string,
	frozenFor?: string
) => {
	const shows = showsInHousehold(from);
	const tables = await Promise.all(
		catalogTables(database).map(async (table) => ({
			table,
			rows: await table.filter(shows).toArray()
		}))
	);
	const catalog = tables.flatMap(({ rows }) => rows);
	const used = catalogIdsInUse(records, catalog);
	const inReview = catalog.filter(({ id, status }) => status === 'in_review' && used.has(id));
	const ids = new Set(
		inReview
			.filter(
				({ householdId, submittedByUserId }) =>
					householdId === from || (frozenFor !== undefined && submittedByUserId !== frozenFor)
			)
			.map(({ id }) => id)
	);
	let before: number;
	do {
		before = ids.size;
		for (const row of inReview) {
			const references = new Set<string>();
			collectCatalogIds(row, references);
			if (!references.isDisjointFrom(ids)) ids.add(row.id);
		}
	} while (ids.size > before);
	return tables.map(({ table, rows }) => ({ table, rows: rows.filter(({ id }) => ids.has(id)) }));
};

/**
 * Copies a household's meals, check-ins, grocery list, food at home, appliances, and preferences to
 * `to` under new IDs, inside a transaction over every table. Every recipe-following meal becomes a
 * copy of the version it shows now. One whose version is missing is left out, as every view leaves it
 * out. A damaged one, or one whose version a damaged record may decide, is left out too: a copy would
 * keep the wrong recipe for good. The copy gets its own version of the foods, units, and names it
 * uses that the household keeps to itself.
 *
 * `frozenFor` makes the copy a snapshot that nobody else's later changes reach. The shared foods,
 * units, and names in review that it uses are copied too, without a submitter, so they never sync and
 * nobody can pick them. A meal that cannot become a copy keeps following its recipe if it is this person's
 * own.
 */
const copyHouseholdContent = async (
	database: MaalDatabase,
	from: string,
	to: string,
	frozenFor?: string
): Promise<HouseholdCopyResult> => {
	const rows = await database.meals.where('householdId').equals(from).toArray();
	const { decoded, damaged } = decodeRows(
		StoredMealSchema,
		rows.filter((row) => row.followsRecipe === true && !isDeletedRow(row))
	);
	const following = decoded.filter(isLiveMeal).filter(isRecipeFollowingMeal);
	const { contextOf } = await loadMealResolution(database, following);
	const certain = following.filter((meal) => contextOf(meal).complete);
	const copies = new Map(certain.map((meal) => [meal.id, resolveMeal(meal, contextOf(meal))]));
	const ownRecipeIds = new Set<unknown>(
		frozenFor === undefined
			? []
			: await database.recipes.where('ownerUserId').equals(frozenFor).primaryKeys()
	);
	const stillFollowing = new Set(
		rows
			.filter(
				(row) =>
					row.followsRecipe === true && !copies.get(row.id) && ownRecipeIds.has(row.sourceRecipeId)
			)
			.map(({ id }) => id)
	);
	const meals = rows.flatMap((row): (typeof rows)[number][] => {
		if (row.followsRecipe !== true || stillFollowing.has(row.id)) return [row];
		const copy = copies.get(row.id);
		return copy ? [copy] : [];
	});
	const mealIds = new Set(meals.map(({ id }) => id));
	// A meal copy holds its own content, so its check-ins pin nothing.
	const checkIns = (
		await database.mealCheckIns
			.filter((checkIn) => typeof checkIn.mealId === 'string' && mealIds.has(checkIn.mealId))
			.toArray()
	).map((checkIn) =>
		stillFollowing.has(String(checkIn.mealId)) ? checkIn : { ...checkIn, recipeVersionId: null }
	);
	const scoped = await Promise.all(
		(['householdAppliances', ...householdScopedStores] as const).map(async (name) => ({
			table: database.table(name),
			rows: (await database.table(name).where('householdId').equals(from).toArray()) as Record<
				string,
				unknown
			>[]
		}))
	);
	const records = [...meals, ...checkIns, ...scoped.flatMap((store) => store.rows)];
	const catalog = await catalogToCopy(database, records, from, frozenFor);

	const ids = new Set<string>();
	collectIds([records, catalog.map((store) => store.rows)], ids);
	const idMap = new Map<string, string>([[from, to]]);
	for (const id of ids) idMap.set(id, uuidv7());
	const clone = <T>(value: T): T => remapValue(value, idMap) as T;

	await database.meals.bulkAdd(meals.map(clone));
	await database.mealCheckIns.bulkAdd(checkIns.map(clone));
	for (const { table, rows: scopedRows } of scoped) await table.bulkAdd(scopedRows.map(clone));
	for (const { table, rows: catalogRows } of catalog) {
		await table.bulkAdd(catalogRows.map((row) => ({ ...clone(row), submittedByUserId: null })));
	}
	return {
		mealCount: meals.length,
		leftOutMealCount: damaged.length + following.length - certain.length,
		checkInCount: checkIns.length
	};
};

export const forkDetachedHouseholdSnapshot = async (
	database: MaalDatabase,
	input: {
		profileId: string;
		householdId: string;
		name?: string;
		occurredAt?: `${string}Z`;
	}
): Promise<ForkDetachedSnapshotResult> => {
	const profile = await database.profiles.get(input.profileId);
	if (!profile) throw new LocalProfileMissing({ profileId: input.profileId });
	const membership = await database.memberships
		.where('[householdId+workosUserId]')
		.equals([input.householdId, profile.workosUserId])
		.first();
	if (membership?.status !== 'detached') {
		throw new DetachedSnapshotRequired({
			householdId: input.householdId,
			profileId: input.profileId
		});
	}
	const household = await database.households.get(input.householdId);
	if (!household) throw new LocalHouseholdMissing({ householdId: input.householdId });
	const occurredAt = Schema.decodeUnknownSync(UtcInstantSchema)(input.occurredAt ?? nowUtc());
	const newHouseholdId = uuidv7();
	const copied = await database.transaction('rw', database.tables, async () => {
		await database.households.add({
			...household,
			householdId: newHouseholdId,
			name: input.name?.trim() || m.household_copy_of({ name: household.name }),
			createdByUserId: profile.workosUserId,
			deletionState: 'active',
			localOnly: true,
			revision: 1,
			createdAt: occurredAt,
			updatedAt: occurredAt,
			deletedAt: null,
			conflictClocks: {}
		});
		await database.memberships.add({
			membershipId: uuidv7(),
			householdId: newHouseholdId,
			workosUserId: profile.workosUserId,
			roleSlug: 'admin',
			permissions: [
				'households:write',
				'recipes:read',
				'recipes:write',
				'meals:read',
				'meals:write'
			],
			status: 'active',
			directoryManaged: false,
			workosCreatedAt: occurredAt,
			lastVerifiedAt: occurredAt,
			updatedAt: occurredAt,
			detachedAt: null,
			denialCode: null,
			source: 'localFork'
		});
		await database.uiState.put({ key: activeHouseholdKey(input.profileId), value: newHouseholdId });
		// The fork holds no recipes, so every meal in it is a meal copy (spec §4.3).
		return copyHouseholdContent(database, input.householdId, newHouseholdId);
	});
	return { householdId: newHouseholdId, ...copied };
};
