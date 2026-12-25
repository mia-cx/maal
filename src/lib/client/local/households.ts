import { Data, Schema } from 'effect';
import { uuidv7 } from 'uuidv7';

import { loadMealResolution } from '$lib/client/meals/resolution.js';
import { DomainIdSchema, UtcInstantSchema } from '$lib/domain/contracts/primitives.js';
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

import { executeLocalCommand } from './commands.js';
import type { MaalDatabase } from './database.js';
import { decodeRows, isDeletedRow } from './decode-rows.js';
import { activeHouseholdKey, LocalProfileMissing } from './profiles.js';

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

/** The stores {@link copyMealsOnDeparture} reads and writes, for the caller's transaction. */
export const departureStores = (database: MaalDatabase) => [
	database.profiles,
	database.memberships,
	database.households,
	database.meals,
	database.mealCheckIns,
	database.recipeVersions
];

/**
 * Turns a household's live recipe-following meals into meal copies of the versions they show, on
 * this device only, once `leaverUserId`'s membership here has ended (spec §4.3). A household
 * follows only its current members' recipes, so the meals of the leaver's recipes copy. Once no
 * local profile is an active member, the household is a detached snapshot that never syncs again,
 * so every one of its following meals copies. The Worker copies the same meals for the remaining
 * members. A damaged meal, or one whose version a damaged record may decide, stays as it is. Call it
 * inside a transaction over {@link departureStores}.
 */
export const copyMealsOnDeparture = async (
	database: MaalDatabase,
	householdId: string,
	leaverUserId: string
): Promise<void> => {
	const localUsers = new Set(
		(await database.profiles.toArray()).map(({ workosUserId }) => workosUserId)
	);
	const detached =
		(await database.memberships
			.where('householdId')
			.equals(householdId)
			.filter(({ status, workosUserId }) => status === 'active' && localUsers.has(workosUserId))
			.first()) === undefined;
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
	const membership = await database.memberships
		.where('[householdId+workosUserId]')
		.equals([input.householdId, profile.workosUserId])
		.first();
	if (!membership) throw new LocalHouseholdMissing({ householdId: input.householdId });
	const slot = await database.authSlots.where('profileId').equals(input.profileId).first();
	const detachedAt = Schema.decodeUnknownSync(UtcInstantSchema)(input.detachedAt ?? nowUtc());
	const ownSlotIds = new Set([slot?.authSlotId, `signed-out:${input.profileId}`]);

	await database.transaction(
		'rw',
		[database.outbox, database.syncScopes, ...departureStores(database)],
		async () => {
			await database.memberships.update(membership.membershipId, {
				status: 'detached',
				detachedAt,
				denialCode: input.denialCode,
				updatedAt: detachedAt
			});
			await copyMealsOnDeparture(database, input.householdId, profile.workosUserId);
			await database.outbox
				.filter(
					(mutation) =>
						mutation.scopeKind === 'household' &&
						mutation.scopeId === input.householdId &&
						ownSlotIds.has(mutation.authSlotId) &&
						mutation.status !== 'acknowledged'
				)
				.modify({ status: 'quarantined' });
			const localUsers = new Set(
				(await database.profiles.toArray()).map(({ workosUserId }) => workosUserId)
			);
			const remainingMember = await database.memberships
				.where('householdId')
				.equals(input.householdId)
				.filter(({ status, workosUserId }) => status === 'active' && localUsers.has(workosUserId))
				.first();
			// The scope/lease is shared by local profiles; another active member can still sync it.
			if (remainingMember) return;
			await database.syncScopes
				.filter((scope) => scope.scopeKind === 'household' && scope.scopeId === input.householdId)
				.modify({
					state: 'blocked',
					leaseOwner: null,
					leaseExpiresAt: null,
					lastErrorCode: input.denialCode
				});
		}
	);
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
	'householdFoodDisplayPreferences',
	'householdUnitDisplayPreferences'
] as const;

/**
 * Deletes a local-only household (created by import or fork) and everything scoped to it from this
 * device. Remote households go through billing-aware deletion instead and are refused here.
 */
export const deleteLocalHousehold = async (
	database: MaalDatabase,
	input: { profileId: string; householdId: string }
): Promise<void> => {
	const { householdId } = input;
	const household = await database.households.get(householdId);
	if (!household) throw new LocalHouseholdMissing({ householdId });
	if (!household.localOnly) throw new LocalOnlyHouseholdRequired({ householdId });
	await actorContext(database, input.profileId, householdId, 'households:write');

	await database.transaction('rw', database.tables, async () => {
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
	});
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

export interface ForkDetachedSnapshotResult {
	readonly householdId: string;
	readonly mealCount: number;
	/** Meals that are not in the fork because of damage. */
	readonly leftOutMealCount: number;
	readonly checkInCount: number;
}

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
	// The fork holds no recipes, so every meal in it is a meal copy (spec §4.3). Detaching copied the
	// snapshot's recipe-following meals; one whose version was not here then forks as the copy it
	// shows now, or is left out while its version is missing, as every view leaves it out. A damaged
	// meal is left out too, and so is one whose version a damaged record may decide: a copy would
	// keep the wrong recipe for good. The snapshot keeps the original.
	const rows = await database.meals.where('householdId').equals(input.householdId).toArray();
	const { decoded, damaged } = decodeRows(
		StoredMealSchema,
		rows.filter((row) => row.followsRecipe === true && !isDeletedRow(row))
	);
	const following = decoded.filter(isLiveMeal).filter(isRecipeFollowingMeal);
	const { contextOf } = await loadMealResolution(database, following);
	const certain = following.filter((meal) => contextOf(meal).complete);
	const copies = new Map(certain.map((meal) => [meal.id, resolveMeal(meal, contextOf(meal))]));
	const meals = rows.flatMap((row): (typeof rows)[number][] => {
		if (row.followsRecipe !== true) return [row];
		const copy = copies.get(row.id);
		return copy ? [copy] : [];
	});
	const mealIds = new Set(meals.map(({ id }) => id));
	// A meal copy holds its own content, so its check-ins in the fork pin nothing.
	const checkIns = (
		await database.mealCheckIns
			.filter((checkIn) => typeof checkIn.mealId === 'string' && mealIds.has(checkIn.mealId))
			.toArray()
	).map((checkIn) => ({ ...checkIn, recipeVersionId: null }));
	const appliances = await database.householdAppliances
		.where('householdId')
		.equals(input.householdId)
		.toArray();
	const scopedRows = new Map<(typeof householdScopedStores)[number], Record<string, unknown>[]>();
	for (const tableName of householdScopedStores) {
		scopedRows.set(
			tableName,
			(await database
				.table(tableName)
				.where('householdId')
				.equals(input.householdId)
				.toArray()) as Record<string, unknown>[]
		);
	}

	const ids = new Set<string>();
	for (const record of [...meals, ...checkIns, ...appliances, ...scopedRows.values()].flat()) {
		collectIds(record, ids);
	}
	const idMap = new Map<string, string>([[input.householdId, newHouseholdId]]);
	for (const id of ids) idMap.set(id, uuidv7());
	const clone = <T>(value: T): T => remapValue(value, idMap) as T;
	const forkedMeals = meals.map((meal) => ({ ...clone(meal), householdId: newHouseholdId }));
	const forkedCheckIns = checkIns.map((checkIn) => clone(checkIn));
	const forkedAppliances = appliances.map((appliance) => ({
		...clone(appliance),
		householdId: newHouseholdId
	}));

	await database.transaction('rw', database.tables, async () => {
		await database.households.add({
			...household,
			householdId: newHouseholdId,
			name: input.name?.trim() || `${household.name} (local copy)`,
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
		if (forkedMeals.length) await database.meals.bulkAdd(forkedMeals);
		if (forkedCheckIns.length) await database.mealCheckIns.bulkAdd(forkedCheckIns);
		if (forkedAppliances.length) await database.householdAppliances.bulkAdd(forkedAppliances);
		for (const tableName of householdScopedStores) {
			const rows = (scopedRows.get(tableName) ?? []).map((row) => ({
				...clone(row),
				householdId: newHouseholdId
			}));
			if (rows.length) await database.table(tableName).bulkAdd(rows);
		}
		await database.uiState.put({ key: activeHouseholdKey(input.profileId), value: newHouseholdId });
	});

	return {
		householdId: newHouseholdId,
		mealCount: forkedMeals.length,
		leftOutMealCount: damaged.length + following.length - certain.length,
		checkInCount: forkedCheckIns.length
	};
};
