/**
 * D1 reads and writes for immutable recipe versions (spec §5.2, §8.7), shared by the user and
 * household sync repositories and the MCP domain port.
 */
import { Schema } from 'effect';

import type { MealResolutionContext } from '$lib/domain/meals/recipe-following.js';
import {
	MealCheckInSchema,
	isRecipeFollowingMeal,
	type LiveMeal,
	type RecipeFollowingMeal
} from '$lib/domain/meals/schema.js';
import { RecipeVersionSchema, type RecipeVersion } from '$lib/domain/recipes/versions.js';
import type { HouseholdSyncChange } from '$lib/sync/household-contracts.js';

import { JSON_IDS, camelize, queryAll, type CommitGuard, type SqlValue } from './d1-snapshot.js';
import { sharedChangeStatements, sharedSnapshot, type SharedEntity } from './shared-changes.js';

/** The `recipe_versions` row of a version; its recipe is stored whole as JSON. */
export const recipeVersionRow = (version: Record<string, unknown>): Record<string, SqlValue> => ({
	id: String(version.id),
	owner_user_id: String(version.ownerUserId),
	recipe_id: String(version.recipeId),
	effective_at: String(version.effectiveAt),
	recipe: version.recipe === null ? null : JSON.stringify(version.recipe),
	schema_version: Number(version.schemaVersion),
	revision: Number(version.revision),
	created_at: String(version.createdAt),
	updated_at: String(version.updatedAt),
	deleted_at: (version.deletedAt as string | null) ?? null
});

/** The version a `recipe_versions` row holds, before its conflict clocks are attached. */
export const recipeVersionFromRow = (row: Record<string, unknown>): Record<string, unknown> => {
	const record = camelize(row);
	return {
		...record,
		recipe: typeof record.recipe === 'string' ? JSON.parse(record.recipe) : null
	};
};

/** Every stored version of these recipes, decoded. Undecodable rows are left out. */
export const readRecipeVersions = async (
	database: D1Database,
	recipeIds: readonly string[]
): Promise<RecipeVersion[]> => {
	const unique = [...new Set(recipeIds)];
	if (unique.length === 0) return [];
	return decodeVersionRows(
		await queryAll(
			database,
			`SELECT * FROM recipe_versions WHERE recipe_id IN (${JSON_IDS})`,
			JSON.stringify(unique)
		)
	);
};

/**
 * The versions of these recipes that D1 already had at `instant`. The households that followed a
 * recipe then received all of them (spec §8.7), and none that came later.
 */
export const readRecipeVersionsBy = async (
	database: D1Database,
	recipeIds: readonly string[],
	instant: string
): Promise<RecipeVersion[]> =>
	decodeVersionRows(
		await queryAll(
			database,
			`SELECT r.* FROM recipe_versions r WHERE r.recipe_id IN (${JSON_IDS})
			 AND EXISTS (SELECT 1 FROM sync_entity_versions v WHERE v.audience_kind = 'user'
			  AND v.audience_id = r.owner_user_id AND v.entity_kind = 'recipeVersion'
			  AND v.entity_id = r.id AND v.winning_received_at <= ?)`,
			JSON.stringify([...new Set(recipeIds)]),
			instant
		)
	);

/**
 * The stored versions of these recipes that `householdId` receives: those of a current member's
 * recipe that one of its live recipe-following meals follows (spec §8.7). The check and the read are
 * one statement, so a departure that copies the household's meals after a reader read them leaves
 * the leaver's versions out here, instead of sharing an edit they made after leaving. A meal read
 * before the departure then resolves to nothing, as a meal whose version has not arrived does.
 */
export const readHouseholdRecipeVersions = async (
	database: D1Database,
	householdId: string,
	recipeIds: readonly string[]
): Promise<RecipeVersion[]> => {
	const unique = [...new Set(recipeIds)];
	if (unique.length === 0) return [];
	return decodeVersionRows(
		await queryAll(
			database,
			`SELECT v.* FROM recipe_versions v
			 WHERE v.recipe_id IN (${JSON_IDS})
			 AND EXISTS (SELECT 1 FROM meals m JOIN household_memberships hm
			   ON hm.household_id = m.household_id AND hm.workos_user_id = v.owner_user_id
			   AND hm.status = 'active'
			  WHERE m.household_id = ? AND m.followed_recipe_id = v.recipe_id
			   AND m.deleted_at IS NULL)`,
			JSON.stringify(unique),
			householdId
		)
	);
};

const decodeVersionRows = (rows: readonly Record<string, unknown>[]): RecipeVersion[] =>
	rows.flatMap((row) => {
		try {
			return [
				Schema.decodeUnknownSync(RecipeVersionSchema)({
					...recipeVersionFromRow(row),
					conflictClocks: {}
				})
			];
		} catch {
			return [];
		}
	});

/**
 * Reads what these meals of `householdId` resolve against in D1: the versions of their recipes the
 * household receives, the live check-ins on them, and the household's timezone (spec §5.3). A
 * household follows only its current members' recipes and receives every version of them
 * (spec §8.7), so this is the same rule as on a device, from the same data. `readVersions` is for a
 * departure, which has to find what a meal shows even when its link was left behind before.
 */
export const loadMealResolution = async (
	database: D1Database,
	householdId: string,
	meals: readonly LiveMeal[],
	readVersions = (recipeIds: readonly string[]) =>
		readHouseholdRecipeVersions(database, householdId, recipeIds)
): Promise<(meal: RecipeFollowingMeal) => MealResolutionContext> => {
	const following = meals.filter(isRecipeFollowingMeal);
	if (following.length === 0) return () => ({ versions: [], checkIns: [], timeZone: null });
	const [versionsByRecipe, checkInRows, household] = await Promise.all([
		readVersions(following.map(({ sourceRecipeId }) => sourceRecipeId)).then((versions) =>
			Map.groupBy(versions, ({ recipeId }) => recipeId)
		),
		queryAll(
			database,
			`SELECT * FROM meal_check_ins WHERE deleted_at IS NULL AND meal_id IN (${JSON_IDS})`,
			JSON.stringify(following.map(({ id }) => id))
		),
		database
			.prepare('SELECT timezone FROM households WHERE household_id = ?')
			.bind(householdId)
			.first<{ timezone: string | null }>()
	]);
	const checkIns = checkInRows.flatMap((row) => {
		try {
			return [
				Schema.decodeUnknownSync(MealCheckInSchema)({
					...camelize(row, ['household_id']),
					conflictClocks: {}
				})
			];
		} catch {
			return [];
		}
	});
	const checkInsByMeal = Map.groupBy(checkIns, ({ mealId }) => mealId);
	return (meal) => ({
		versions: versionsByRecipe.get(meal.sourceRecipeId) ?? [],
		checkIns: checkInsByMeal.get(meal.id) ?? [],
		timeZone: household?.timezone ?? null
	});
};

/** The newest sequence of any version of the recipe bound to `?` in its owner's user audience. */
export const VERSION_HEAD_SQL = `(SELECT COALESCE(MAX(v.last_sequence), 0) FROM sync_entity_versions v
	JOIN recipe_versions r ON r.id = v.entity_id
	WHERE v.audience_kind = 'user' AND v.entity_kind = 'recipeVersion' AND r.recipe_id = ?)`;

/**
 * 1 when the user bound to the first `?` is an active member of the household bound to the second,
 * else 0. A household follows only its current members' recipes (spec §8.7).
 */
export const ACTIVE_MEMBER_SQL = `(EXISTS (SELECT 1 FROM household_memberships
	WHERE workos_user_id = ? AND household_id = ? AND status = 'active'))`;

/**
 * 1 when a live meal in the household bound to the first `?` follows the recipe bound to the second,
 * other than the meal bound to the third. A meal that starts following is no proof that the
 * household received the recipe before.
 */
export const OTHER_MEAL_FOLLOWS_SQL = `(EXISTS (SELECT 1 FROM meals
	WHERE household_id = ? AND followed_recipe_id = ? AND id <> ? AND deleted_at IS NULL))`;

/** How many households in the JSON list bound to the second `?` the first `?` is an active member of. */
export const ACTIVE_MEMBERSHIPS_SQL = `(SELECT COUNT(*) FROM household_memberships
	WHERE workos_user_id = ? AND status = 'active' AND household_id IN (${JSON_IDS}))`;

/**
 * Households that hold a live recipe-following meal of the recipe bound to the first `?` and that
 * its owner, bound to the second, still belongs to.
 */
const RECEIVING_HOUSEHOLDS_SQL = `SELECT DISTINCT m.household_id FROM meals m
	WHERE m.followed_recipe_id = ? AND m.deleted_at IS NULL
	AND EXISTS (SELECT 1 FROM household_memberships hm WHERE hm.household_id = m.household_id
	 AND hm.workos_user_id = ? AND hm.status = 'active')`;

/**
 * The households a new version of `recipeId` is shared with (spec §8.7), and the guards that hold
 * only while they are exactly these: none gained its first meal of the recipe, lost its last, or
 * lost the owner as a member.
 */
export const householdsReceivingRecipe = async (
	database: D1Database,
	recipeId: string,
	ownerUserId: string
): Promise<{ readonly householdIds: string[]; readonly guards: readonly CommitGuard[] }> => {
	const rows = await queryAll<{ household_id: string }>(
		database,
		RECEIVING_HOUSEHOLDS_SQL,
		recipeId,
		ownerUserId
	);
	const householdIds = rows.map(({ household_id }) => household_id);
	const count = `SELECT COUNT(*) FROM (${RECEIVING_HOUSEHOLDS_SQL}) receiving`;
	return {
		householdIds,
		guards: [
			{ sql: `(${count})`, binds: [recipeId, ownerUserId], value: householdIds.length },
			{
				sql: `(${count} WHERE receiving.household_id IN (${JSON_IDS}))`,
				binds: [recipeId, ownerUserId, JSON.stringify(householdIds)],
				value: householdIds.length
			}
		]
	};
};

/**
 * Statements that share `versions` with each household as pull-only household `recipeVersion`
 * changes, and move each household's latest sequence (spec §8.7). Append them to the batch that
 * commits the version or the meal.
 */
export const sharedVersionStatements = (
	database: D1Database,
	{
		versions,
		...input
	}: {
		readonly versions: readonly RecipeVersion[];
		readonly householdIds: readonly string[];
		readonly actorUserId: string;
		readonly deviceId: string;
		readonly occurredAt: string;
		readonly receivedAt: string;
	}
): D1PreparedStatement[] =>
	sharedChangeStatements(database, { ...input, entities: versions.map(versionEntity) });

/** A version never changes, so its revision is always 1. */
const versionEntity = (version: RecipeVersion): SharedEntity => ({
	entityKind: 'recipeVersion',
	entityId: version.id,
	revision: 1,
	aggregate: version
});

/** A bootstrap entry for a version the household's recipe-following meals resolve among. */
export const sharedVersionSnapshot = (
	version: RecipeVersion,
	sequence: number
): HouseholdSyncChange =>
	sharedSnapshot(versionEntity(version), {
		sequence,
		actorUserId: version.ownerUserId,
		at: version.effectiveAt
	});
