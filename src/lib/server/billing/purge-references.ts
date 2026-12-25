import { uuidv7 } from 'uuidv7';

import { CURRENT_SCHEMA_VERSION } from '$lib/domain/contracts/versions.js';
import { isRecipeAggregate, type StoredRecipe } from '$lib/domain/recipes/schema.js';
import { D1UserSyncRepository } from '$lib/server/sync/d1-repository.js';
import {
	MAX_COMMIT_ATTEMPTS,
	entityHeadSql,
	queryAll,
	readCommitGuard
} from '$lib/server/sync/d1-snapshot.js';

/** How many recipes one purge run rewrites. Each takes a sync commit of its own. */
const REWRITES_PER_RUN = 25;

/** The device these changes name as their origin, so `sync_devices` keeps one row per person. */
const deviceId = '00000000-0000-7000-8000-000000000001';

/**
 * Makes people's recipes forget that they were saved from a household that is being purged. Each is an
 * ordinary server change, so the devices hear of it. It only lands on the recipe it was made from, so
 * an edit that comes in between is read again instead of overwritten. A recipe that can't be written
 * doesn't hold up the purge: only its row forgets the household then.
 *
 * Returns whether that is done, or goes on in the next run.
 */
export const forgetSavedFrom = async (
	database: D1Database,
	householdId: string
): Promise<boolean> => {
	const recipes = await queryAll<{ id: string; owner: string }>(
		database,
		`SELECT id, owner_user_id AS owner FROM recipes WHERE saved_from_household_id = ?
		 ORDER BY id LIMIT ?`,
		householdId,
		REWRITES_PER_RUN
	);
	const people = new D1UserSyncRepository(database);
	/** False when the recipe changed since it was read, or could not be written. */
	const rewrite = async (id: string, actorUserId: string): Promise<boolean> => {
		const { value: basedOn } = await readCommitGuard(
			database,
			entityHeadSql('user'),
			actorUserId,
			'recipe',
			id
		);
		// Without a change of its own it never synced, so no device has it.
		if (basedOn === 0) return false;
		const [stored] = await people.readEntities(actorUserId, [
			{ entityKind: 'recipe', entityId: id }
		]);
		const recipe = stored?.aggregate as StoredRecipe | undefined;
		if (!recipe || !isRecipeAggregate(recipe)) return false;
		const occurredAt = new Date().toISOString() as `${string}Z`;
		const receipt = await people.commit({
			actorUserId,
			deviceId,
			mutation: {
				schemaVersion: CURRENT_SCHEMA_VERSION,
				mutationId: uuidv7(),
				originDeviceId: deviceId,
				entityKind: 'recipe',
				entityId: id,
				conflictGroups: ['header'],
				// A recipe in the bin stays there.
				operation: recipe.deletedAt === null ? 'upsert' : 'delete',
				occurredAt,
				aggregate: { ...recipe, savedFromHouseholdId: null }
			},
			mode: 'live',
			receivedAt: occurredAt,
			basedOn,
			versionsRecipe: true
		});
		return receipt.status !== 'rejected';
	};
	for (const { id, owner } of recipes) {
		let done = false;
		for (let attempt = 1; !done && attempt <= MAX_COMMIT_ATTEMPTS; attempt += 1) {
			done = await rewrite(id, owner).catch((cause: unknown) => {
				const error = cause instanceof Error ? cause.name : 'UnknownError';
				console.error(JSON.stringify({ event: 'purge_reference_failed', error }));
				return false;
			});
		}
		if (!done) {
			await database
				.prepare('UPDATE recipes SET saved_from_household_id = NULL WHERE id = ?')
				.bind(id)
				.run();
		}
	}
	return recipes.length < REWRITES_PER_RUN;
};
