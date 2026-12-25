import { uuidv7 } from 'uuidv7';

import { D1RemoteDomainPort } from '$lib/server/domain/remote-port.js';
import { keepingCatalogRows } from '$lib/server/sync/catalog.js';
import { queryAll } from '$lib/server/sync/d1-snapshot.js';
import { ServerSyncUnavailable } from '$lib/server/sync/errors.js';

/** How many recipes and meals one purge run rewrites. Each takes a sync commit of its own. */
const REWRITES_PER_RUN = 25;

/** SQL that is true when the recipe or meal `a` uses a food or unit that household `?1` owns. */
const usesOwned = (owner: 'recipe' | 'meal'): string => {
	const units = 'SELECT id FROM units WHERE household_id = ?1';
	return `(EXISTS (SELECT 1 FROM ${owner}_ingredients p WHERE p.${owner}_id = a.id
	  AND (p.food_id IN (SELECT id FROM foods WHERE household_id = ?1) OR p.unit_id IN (${units})))
	 OR EXISTS (SELECT 1 FROM ${owner}_nutrition_facts p WHERE p.${owner}_id = a.id
	  AND p.unit_id IN (${units}))
	 OR EXISTS (SELECT 1 FROM ${owner}_instruction_events p JOIN ${owner}_instructions s
	  ON s.id = p.${owner}_instruction_id WHERE s.${owner}_id = a.id AND p.unit_id IN (${units})))`;
};

/** SQL that is true when the audience holds the record `a`, so a device can have it. */
const isSynced = (audience: 'user' | 'household', id: string, kind: 'recipe' | 'meal'): string =>
	`EXISTS (SELECT 1 FROM sync_entity_versions v WHERE v.audience_kind = '${audience}'
	  AND v.audience_id = ${id} AND v.entity_kind = '${kind}' AND v.entity_id = a.id)`;

const idsOf = async (database: D1Database, table: 'foods' | 'units', householdId: string) => {
	const rows = await queryAll<{ id: string }>(
		database,
		`SELECT id FROM ${table} WHERE household_id = ?`,
		householdId
	);
	return new Set(rows.map(({ id }) => id));
};

/**
 * Takes a household that is being purged out of the records that outlive it: people's own recipes,
 * and other households' meals. They stop naming its foods and units and keep their words, and a
 * recipe forgets that it was saved from there. Each is an ordinary server change, so the change log,
 * the devices, and the rows agree. Returns whether that is done; otherwise the next run goes on.
 */
export const releasePurgedReferences = async (
	database: D1Database,
	householdId: string
): Promise<boolean> => {
	const [foods, units] = await Promise.all([
		idsOf(database, 'foods', householdId),
		idsOf(database, 'units', householdId)
	]);
	const keeps = { food: (id: string) => !foods.has(id), unit: (id: string) => !units.has(id) };
	const port = new D1RemoteDomainPort(database, uuidv7());
	let written = 0;
	let busy = false;
	const attempt = async (write: () => Promise<unknown>) => {
		try {
			await write();
			written += 1;
		} catch (cause) {
			// Another write kept winning, so this one waits for the next run.
			if (cause instanceof ServerSyncUnavailable) busy = true;
			console.error(
				JSON.stringify({
					event: 'purge_reference_failed',
					error: cause instanceof Error ? cause.name : 'UnknownError'
				})
			);
		}
	};

	const recipes = await queryAll<{ id: string; owner_user_id: string }>(
		database,
		`SELECT a.id, a.owner_user_id FROM recipes a
		 WHERE (a.saved_from_household_id = ?1 OR ${usesOwned('recipe')})
		 AND ${isSynced('user', 'a.owner_user_id', 'recipe')} ORDER BY a.id LIMIT ?2`,
		householdId,
		REWRITES_PER_RUN
	);
	for (const { id, owner_user_id: actorUserId } of recipes) {
		const recipe = await port.getUserRecipe(actorUserId, id);
		if (recipe === null) continue;
		const { savedFromHouseholdId } = recipe;
		await attempt(() =>
			port.writeUserRecipe({
				actorUserId,
				aggregate: {
					...keepingCatalogRows(recipe, keeps),
					savedFromHouseholdId: savedFromHouseholdId === householdId ? null : savedFromHouseholdId
				},
				conflictGroups: ['header', 'ingredients', 'instructions', 'nutrition'],
				// A recipe in the bin stays there.
				operation: recipe.deletedAt === null ? 'upsert' : 'delete'
			})
		);
	}

	const meals = await queryAll<{ id: string; household_id: string; member: string | null }>(
		database,
		`SELECT a.id, a.household_id, (SELECT m.workos_user_id FROM household_memberships m
		  WHERE m.household_id = a.household_id AND m.status = 'active' LIMIT 1) AS member
		 FROM meals a WHERE a.household_id <> ?1 AND ${usesOwned('meal')}
		 AND ${isSynced('household', 'a.household_id', 'meal')} ORDER BY a.id LIMIT ?2`,
		householdId,
		REWRITES_PER_RUN
	);
	for (const { id, household_id, member } of meals) {
		const meal = member === null ? null : await port.getHouseholdMeal(household_id, id);
		if (member === null || meal === null) continue;
		await attempt(() =>
			port.writeHouseholdMeal({
				actorUserId: member,
				householdId: household_id,
				aggregate: keepingCatalogRows(meal, keeps),
				conflictGroups: ['ingredients', 'instructions', 'nutrition'],
				operation: 'upsert'
			})
		);
	}
	// What no write could change doesn't hold up the purge, which clears the rows themselves.
	const more = recipes.length === REWRITES_PER_RUN || meals.length === REWRITES_PER_RUN;
	return !busy && !(more && written > 0);
};
