import { uuidv7 } from 'uuidv7';

import { CURRENT_SCHEMA_VERSION } from '$lib/domain/contracts/versions.js';
import { isMealAggregate, type StoredMeal } from '$lib/domain/meals/schema.js';
import { isRecipeAggregate, type StoredRecipe } from '$lib/domain/recipes/schema.js';
import type { UserFoodPreference } from '$lib/domain/taxonomy/schema.js';
import { keepingCatalogRows, keptFoodNameSql } from '$lib/server/sync/catalog.js';
import {
	MAX_COMMIT_ATTEMPTS,
	entityHeadSql,
	queryAll,
	readCommitGuard,
	type AudienceKind
} from '$lib/server/sync/d1-snapshot.js';
import { D1UserSyncRepository } from '$lib/server/sync/d1-repository.js';
import { D1HouseholdSyncRepository } from '$lib/server/sync/household-d1-repository.js';
import type { MutationReceipt } from '$lib/sync/contracts.js';

/** How many recipes and meals one purge run rewrites. Each takes a sync commit of its own. */
const REWRITES_PER_RUN = 25;

/** The device these changes name as their origin, so `sync_devices` keeps one row per person. */
const deviceId = '00000000-0000-7000-8000-000000000001';

/** A member who can write the meal `a`. */
const MEMBER_OF_MEAL = `SELECT m.workos_user_id FROM household_memberships m
	WHERE m.household_id = a.household_id AND m.status = 'active' LIMIT 1`;

/**
 * SQL that is true when a device can have the recipe or meal `a`: it synced, and for a meal, its
 * household still has a member.
 */
export const isSynced = (kind: 'recipe' | 'meal'): string => {
	const [audience, audienceId] =
		kind === 'recipe' ? ['user', 'a.owner_user_id'] : ['household', 'a.household_id'];
	return `(EXISTS (SELECT 1 FROM sync_entity_versions v WHERE v.audience_kind = '${audience}'
	  AND v.audience_id = ${audienceId} AND v.entity_kind = '${kind}' AND v.entity_id = a.id)
	 ${kind === 'recipe' ? '' : `AND EXISTS (${MEMBER_OF_MEAL})`})`;
};

/** SQL that is true when the recipe or meal `a` uses a food or unit that household `?1` owns. */
const usesOwned = (kind: 'recipe' | 'meal'): string => {
	const units = 'SELECT id FROM units WHERE household_id = ?1';
	return `(EXISTS (SELECT 1 FROM ${kind}_ingredients p WHERE p.${kind}_id = a.id
	  AND (p.food_id IN (SELECT id FROM foods WHERE household_id = ?1) OR p.unit_id IN (${units})))
	 OR EXISTS (SELECT 1 FROM ${kind}_nutrition_facts p WHERE p.${kind}_id = a.id
	  AND p.unit_id IN (${units}))
	 OR EXISTS (SELECT 1 FROM ${kind}_instruction_events p JOIN ${kind}_instructions s
	  ON s.id = p.${kind}_instruction_id WHERE s.${kind}_id = a.id AND p.unit_id IN (${units})))`;
};

const RECIPES_TO_RELEASE = `FROM recipes a
	WHERE (a.saved_from_household_id = ?1 OR ${usesOwned('recipe')}) AND ${isSynced('recipe')}`;
const MEALS_TO_RELEASE = `FROM meals a
	WHERE a.household_id <> ?1 AND ${usesOwned('meal')} AND ${isSynced('meal')}`;

/** The name of the food in preference `a`. A former member can have noted one too. */
const NOTED_FOOD_NAME = keptFoodNameSql('a.food_id', 'a.workos_user_id', { formerMembers: true });
const PREFERENCES_TO_NAME = `FROM user_food_preferences a WHERE a.food_name IS NULL
	AND a.food_id IN (SELECT id FROM foods WHERE household_id = ?1) AND ${NOTED_FOOD_NAME} IS NOT NULL`;

/**
 * SQL that is true while something that syncs still names household `?1`, or a food or unit of it, or
 * lacks the name of one that it needs. Deleting those rows then would change it behind the back of
 * every device.
 */
export const STILL_REFERENCED_SQL = `(EXISTS (SELECT 1 ${RECIPES_TO_RELEASE})
	OR EXISTS (SELECT 1 ${MEALS_TO_RELEASE}) OR EXISTS (SELECT 1 ${PREFERENCES_TO_NAME}))`;

/** SQL for how many records of each kind household `?1` still waits for. */
export const WAITS_FOR_SQL = `(SELECT COUNT(*) ${RECIPES_TO_RELEASE}) AS recipes,
	(SELECT COUNT(*) ${MEALS_TO_RELEASE}) AS meals,
	(SELECT COUNT(*) ${PREFERENCES_TO_NAME}) AS foodPreferences`;

const GROUP_OF = {
	foodName: 'row',
	savedFromHouseholdId: 'header',
	ingredients: 'ingredients',
	instructionEvents: 'instructions',
	nutritionFacts: 'nutrition'
} as const;

/** The mutation that turns `before` into `aggregate`, or null when they are the same. */
const mutationTo = <
	Kind extends 'recipe' | 'meal' | 'userFoodPreference',
	A extends { readonly id: string; readonly deletedAt: string | null }
>(
	entityKind: Kind,
	before: A,
	aggregate: A
) => {
	const changed = Object.entries(GROUP_OF).filter(
		([field]) =>
			JSON.stringify(Reflect.get(before, field)) !== JSON.stringify(Reflect.get(aggregate, field))
	);
	const [group, ...groups] = changed.map(([, group]) => group);
	if (group === undefined) return null;
	return {
		schemaVersion: CURRENT_SCHEMA_VERSION,
		mutationId: uuidv7(),
		originDeviceId: deviceId,
		entityKind,
		entityId: before.id,
		conflictGroups: [group, ...groups] as [string, ...string[]],
		// A recipe in the bin stays there.
		operation: before.deletedAt === null ? ('upsert' as const) : ('delete' as const),
		occurredAt: new Date().toISOString() as `${string}Z`,
		aggregate
	};
};

/** Tries a write a few times. It starts over from what D1 holds then. False when it never works. */
const written = async (write: () => Promise<MutationReceipt | null>): Promise<boolean> => {
	for (let attempt = 1; attempt <= MAX_COMMIT_ATTEMPTS; attempt += 1) {
		try {
			if ((await write())?.status !== 'rejected') return true;
		} catch (cause) {
			const error = cause instanceof Error ? cause.name : 'UnknownError';
			console.error(JSON.stringify({ event: 'purge_reference_failed', error }));
		}
	}
	return false;
};

/**
 * Takes a household that is being purged out of the records that outlive it: people's own recipes,
 * and other households' meals. They stop naming its foods and units and keep their words, and a
 * recipe forgets that it was saved from there. A food preference that lacks the name of its food gets
 * it. Each is an ordinary server change, so the change log, the devices, and the rows agree. It only
 * lands on the record it was made from, so an edit that comes in between is read again instead of
 * overwritten.
 *
 * Returns whether that is done. Otherwise the purge stops, and goes on the next night.
 */
export const releasePurgedReferences = async (
	database: D1Database,
	householdId: string
): Promise<boolean> => {
	const owned = async (table: 'foods' | 'units') => {
		const sql = `SELECT id FROM ${table} WHERE household_id = ?`;
		return new Set(
			(await queryAll<{ id: string }>(database, sql, householdId)).map(({ id }) => id)
		);
	};
	const [foods, units] = [await owned('foods'), await owned('units')];
	const keeps = { food: (id: string) => !foods.has(id), unit: (id: string) => !units.has(id) };
	/** The sequence of the record's last change. Read it before the record. */
	const headOf = async (audience: AudienceKind, audienceId: string, kind: string, id: string) =>
		(await readCommitGuard(database, entityHeadSql(audience), audienceId, kind, id)).value;

	const recipes = await queryAll<{ id: string; owner: string }>(
		database,
		`SELECT a.id, a.owner_user_id AS owner ${RECIPES_TO_RELEASE} ORDER BY a.id LIMIT ?2`,
		householdId,
		REWRITES_PER_RUN
	);
	const people = new D1UserSyncRepository(database);
	for (const { id, owner: actorUserId } of recipes) {
		const done = await written(async () => {
			const basedOn = await headOf('user', actorUserId, 'recipe', id);
			const [stored] = await people.readEntities(actorUserId, [
				{ entityKind: 'recipe', entityId: id }
			]);
			const recipe = stored?.aggregate as StoredRecipe | undefined;
			if (!recipe || !isRecipeAggregate(recipe)) return null;
			const wasSavedHere = recipe.savedFromHouseholdId === householdId;
			const released = keepingCatalogRows(recipe, keeps);
			const mutation = mutationTo('recipe', recipe, {
				...released,
				// A device keeps its own link on a line where the server has none, because the server may
				// not have that food yet. A new line has no link here to keep.
				ingredients: released.ingredients.map((line, index) => {
					const { foodId, unitId } = recipe.ingredients[index]!;
					return foodId === line.foodId && unitId === line.unitId
						? line
						: { ...line, id: uuidv7() };
				}),
				...(wasSavedHere && { savedFromHouseholdId: null })
			});
			if (mutation === null) return null;
			const receivedAt = mutation.occurredAt;
			const input = { actorUserId, deviceId, mutation, mode: 'live' as const, receivedAt };
			return people.commit({ ...input, basedOn, versionsRecipe: true });
		});
		if (!done) return false;
	}

	const preferences = await queryAll<{ id: string; owner: string; foodName: string }>(
		database,
		`SELECT a.id, a.workos_user_id AS owner, ${NOTED_FOOD_NAME} AS foodName ${PREFERENCES_TO_NAME}
		 ORDER BY a.id LIMIT ?2`,
		householdId,
		REWRITES_PER_RUN
	);
	for (const { id, owner: actorUserId, foodName } of preferences) {
		const done = await written(async () => {
			const basedOn = await headOf('user', actorUserId, 'userFoodPreference', id);
			const [stored] = await people.readEntities(actorUserId, [
				{ entityKind: 'userFoodPreference', entityId: id }
			]);
			const preference = stored?.aggregate as UserFoodPreference | undefined;
			if (!preference) return null;
			const mutation = mutationTo('userFoodPreference', preference, { ...preference, foodName });
			if (mutation === null) return null;
			const receivedAt = mutation.occurredAt;
			// It keeps its time, so what the person changed since, offline, still counts as later.
			const kept = { ...mutation, occurredAt: preference.updatedAt };
			const input = { actorUserId, deviceId, mutation: kept, mode: 'live' as const, receivedAt };
			return people.commit({ ...input, basedOn });
		});
		if (!done) return false;
	}

	const meals = await queryAll<{ id: string; household: string; member: string }>(
		database,
		`SELECT a.id, a.household_id AS household, (${MEMBER_OF_MEAL}) AS member
		 ${MEALS_TO_RELEASE} ORDER BY a.id LIMIT ?2`,
		householdId,
		REWRITES_PER_RUN
	);
	const households = new D1HouseholdSyncRepository(database);
	for (const { id, household, member: actorUserId } of meals) {
		const done = await written(async () => {
			const basedOn = await headOf('household', household, 'meal', id);
			const [stored] = await households.readEntities(household, [
				{ entityKind: 'meal', entityId: id }
			]);
			const meal = stored?.aggregate as StoredMeal | undefined;
			if (!meal || !isMealAggregate(meal)) return null;
			const mutation = mutationTo('meal', meal, keepingCatalogRows(meal, keeps));
			if (mutation === null) return null;
			const receivedAt = mutation.occurredAt;
			const input = { actorUserId, deviceId, mutation, mode: 'live' as const, receivedAt };
			return households.commit({ ...input, householdId: household, basedOn });
		});
		if (!done) return false;
	}
	return [recipes, preferences, meals].every(({ length }) => length < REWRITES_PER_RUN);
};
