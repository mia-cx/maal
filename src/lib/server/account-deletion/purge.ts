import type Stripe from 'stripe';
import { uuidv7 } from 'uuidv7';

import { subscriptionIsOpen } from '$lib/domain/billing/capability.js';
import { leavePlanRunning, runsOut } from '$lib/server/billing/departed-customers.js';
import { BillingRepository, deleteInOrder } from '$lib/server/billing/repository.js';
import { missingStripeResource } from '$lib/server/billing/trial-maintenance.js';
import { HouseholdAdministrationRepository } from '$lib/server/household-administration/repository.js';
import { forgetSubmitterStatements } from '$lib/server/sync/catalog.js';
import { queryAll } from '$lib/server/sync/d1-snapshot.js';

/** The WorkOS calls the purge makes. Each one succeeds when its target is already gone. */
export interface AccountPurgeIdentity {
	deleteUser(workosUserId: string): Promise<void>;
	/** The active members of a household, or none when WorkOS no longer has it. */
	listMemberIds(householdId: string): Promise<readonly string[]>;
}

const ownedRows = (table: string, column: string): string =>
	`DELETE FROM ${table} WHERE rowid IN (
		SELECT rowid FROM ${table} WHERE ${column} = ?1 ORDER BY rowid LIMIT ?2
	)`;

/**
 * Everything that belongs to the person alone, children before parents so that each statement stays
 * within its row limit. The sync tables have no foreign key to `users`, so nothing cascades to them.
 */
const ACCOUNT_PURGE_STATEMENTS = [
	`DELETE FROM recipe_instruction_events WHERE rowid IN (
		SELECT event.rowid FROM recipe_instruction_events event
		JOIN recipe_instructions instruction ON instruction.id = event.recipe_instruction_id
		JOIN recipes recipe ON recipe.id = instruction.recipe_id
		WHERE recipe.owner_user_id = ?1 ORDER BY event.rowid LIMIT ?2
	)`,
	...[
		'recipe_appliance_requirements',
		'recipe_classifications',
		'recipe_ingredients',
		'recipe_instructions',
		'recipe_media',
		'recipe_nutrition_facts'
	].map(
		(table) =>
			`DELETE FROM ${table} WHERE rowid IN (
				SELECT child.rowid FROM ${table} child JOIN recipes recipe ON recipe.id = child.recipe_id
				WHERE recipe.owner_user_id = ?1 ORDER BY child.rowid LIMIT ?2
			)`
	),
	ownedRows('recipe_versions', 'owner_user_id'),
	ownedRows('recipes', 'owner_user_id'),
	ownedRows('user_food_preferences', 'workos_user_id'),
	ownedRows('user_food_display_overrides', 'workos_user_id'),
	ownedRows('user_unit_display_overrides', 'workos_user_id'),
	ownedRows('mcp_keys', 'owner_user_id'),
	// Other people's connections through a client of this person end with that client.
	`DELETE FROM mcp_keys WHERE rowid IN (
		SELECT connection.rowid FROM mcp_keys connection
		JOIN mcp_oauth_clients client ON client.id = connection.oauth_client_id
		WHERE client.owner_user_id = ?1 ORDER BY connection.rowid LIMIT ?2
	)`,
	ownedRows('mcp_oauth_clients', 'owner_user_id'),
	ownedRows('sync_devices', 'workos_user_id'),
	...[
		'sync_mutation_receipts',
		'sync_changes',
		'sync_entity_versions',
		'sync_tombstones',
		'sync_scope_state'
	].map((table) => ownedRows(table, `audience_kind = 'user' AND audience_id`))
] as const;

/** Who else pays through a Stripe customer now, or `null` when nobody does. */
const payerBesides = async (
	database: D1Database,
	customerId: string,
	workosUserId: string
): Promise<string | null> =>
	(
		await database
			.prepare(
				`SELECT subscriber_user_id FROM billing_subscriptions
				 WHERE stripe_customer_id = ? AND subscriber_user_id <> ?`
			)
			.bind(customerId, workosUserId)
			.first<{ subscriber_user_id: string }>()
	)?.subscriber_user_id ?? null;

const refusedByStripe = (cause: unknown): boolean =>
	typeof cause === 'object' && cause !== null && 'statusCode' in cause && cause.statusCode === 400;

/**
 * Deletes the person's Stripe customers, which also ends any subscription on them. Only a cancelled
 * plan that others in the household still use runs until its paid period ends. D1 knows the
 * customers they pay through, which can name whoever paid for the household before. Stripe knows the
 * ones that name them, which D1 never recorded if nobody finished the checkout.
 */
const deleteStripeCustomers = async (
	stripe: Stripe,
	database: D1Database,
	identity: AccountPurgeIdentity,
	workosUserId: string,
	now: string
): Promise<void> => {
	const [named, paidThrough] = await Promise.all([
		stripe.customers.search({
			query: `metadata['workosUserId']:'${workosUserId}'`,
			limit: 100
		}),
		queryAll<{ stripe_customer_id: string }>(
			database,
			'SELECT stripe_customer_id FROM billing_subscriptions WHERE subscriber_user_id = ?',
			workosUserId
		)
	]);
	const customerIds = new Set([
		...named.data.map(({ id }) => id),
		...paidThrough.map(({ stripe_customer_id }) => stripe_customer_id)
	]);
	for (const customerId of customerIds) {
		try {
			const subscriptions = await stripe.subscriptions.list({
				customer: customerId,
				status: 'all',
				limit: 100
			});
			const paidByOther = await payerBesides(database, customerId, workosUserId);
			const cancelled = paidByOther === null ? subscriptions.data.find(runsOut) : undefined;
			const householdId = cancelled?.metadata.householdId;
			const staysInUse =
				!!householdId &&
				(await identity.listMemberIds(householdId)).some((id) => id !== workosUserId);
			// Later events about these subscriptions must not find the household or the person again.
			for (const { id, metadata, status } of subscriptions.data) {
				if (metadata.workosUserId !== workosUserId) continue;
				if (staysInUse && id === cancelled?.id) continue;
				try {
					await stripe.subscriptions.update(id, {
						metadata: { householdId: '', workosUserId: '' }
					});
				} catch (cause) {
					// Stripe limits what can change on an ended subscription, and it bills nothing anymore.
					if (subscriptionIsOpen(status) || !refusedByStripe(cause)) throw cause;
				}
			}
			if (paidByOther !== null) {
				// Someone else now pays through the customer this person created.
				await stripe.customers.update(customerId, {
					email: '',
					name: '',
					metadata: { workosUserId: paidByOther }
				});
				continue;
			}
			if (cancelled && staysInUse) {
				await leavePlanRunning({
					stripe,
					repository: new BillingRepository(database),
					customerId,
					subscription: cancelled,
					householdId,
					now
				});
				continue;
			}
			await stripe.customers.del(customerId);
		} catch (cause) {
			// An earlier run can have deleted the customer already.
			if (!missingStripeResource(cause)) throw cause;
		}
		// Last, because an interrupted run finds the customer through this row. Without it, the
		// household's next checkout creates a customer of its own.
		await database
			.prepare('DELETE FROM billing_subscriptions WHERE stripe_customer_id = ?')
			.bind(customerId)
			.run();
	}
};

/**
 * Removes the person from one household in a single batch, their membership row last of all, so an
 * interrupted purge finds the household again. The changes other members have not pulled may name the
 * person or carry their check-ins, so the whole log goes and every device reloads from a snapshot.
 */
const forgetMember = async (
	database: D1Database,
	householdId: string,
	workosUserId: string,
	now: string
): Promise<void> => {
	const markerId = uuidv7();
	const run = (sql: string, ...binds: string[]) => database.prepare(sql).bind(...binds);
	await database.batch([
		run(
			`DELETE FROM sync_entity_versions
			 WHERE audience_kind = 'household' AND audience_id = ?1 AND entity_kind = 'meal_check_in'
			 AND entity_id IN (
			  SELECT id FROM meal_check_ins WHERE household_id = ?1 AND reporter_user_id = ?2)`,
			householdId,
			workosUserId
		),
		run(
			'DELETE FROM meal_check_ins WHERE household_id = ? AND reporter_user_id = ?',
			householdId,
			workosUserId
		),
		run(
			`UPDATE sync_entity_versions SET winning_actor_user_id = NULL
			 WHERE audience_kind = 'household' AND audience_id = ? AND winning_actor_user_id = ?`,
			householdId,
			workosUserId
		),
		run(
			`UPDATE meals SET planned_cook_user_id = NULL
			 WHERE household_id = ? AND planned_cook_user_id = ?`,
			householdId,
			workosUserId
		),
		run(
			`UPDATE households SET created_by_user_id = NULL
			 WHERE household_id = ? AND created_by_user_id = ?`,
			householdId,
			workosUserId
		),
		// The marker takes a sequence no device has reached, so every cursor is behind the new floor.
		run(
			`INSERT INTO sync_changes
			 (mutation_id, actor_user_id, origin_device_id, audience_kind, audience_id, entity_kind,
			  entity_id, conflict_group, operation, resulting_revision, occurred_at, payload)
			 VALUES (?1, '', '', 'household', ?2, 'household', ?2, 'settings', 'upsert', 1, ?3, '{}')`,
			markerId,
			householdId,
			now
		),
		run(
			`UPDATE sync_scope_state SET
			  bootstrap_generation = bootstrap_generation + 1,
			  earliest_retained_sequence = (SELECT seq FROM sync_changes WHERE mutation_id = ?1),
			  latest_sequence = (SELECT seq FROM sync_changes WHERE mutation_id = ?1), updated_at = ?3
			 WHERE audience_kind = 'household' AND audience_id = ?2`,
			markerId,
			householdId,
			now
		),
		run(
			`DELETE FROM sync_changes WHERE audience_kind = 'household' AND audience_id = ?`,
			householdId
		),
		run(
			'DELETE FROM household_memberships WHERE household_id = ? AND workos_user_id = ?',
			householdId,
			workosUserId
		)
	]);
};

const leaveHouseholds = async (
	database: D1Database,
	identity: AccountPurgeIdentity,
	workosUserId: string,
	now: string
): Promise<void> => {
	const memberships = await queryAll<{ household_id: string; membership_id: string }>(
		database,
		'SELECT household_id, membership_id FROM household_memberships WHERE workos_user_id = ?',
		workosUserId
	);
	for (const { household_id: householdId, membership_id: membershipId } of memberships) {
		const others = (await identity.listMemberIds(householdId)).filter((id) => id !== workosUserId);
		if (others.length > 0) {
			// Turns the meals that follow this person's recipes into copies, as when a member leaves.
			await new HouseholdAdministrationRepository(database).markMembershipRevoked(
				membershipId,
				now
			);
		} else {
			// The household purge takes it from here, tonight or on a later night.
			await new BillingRepository(database).claimHouseholdPurge(householdId, workosUserId, now);
		}
		await forgetMember(database, householdId, workosUserId, now);
	}
};

/** Ends the purge in one batch. Every remaining link to the `users` row is set to null with it. */
const finishPurge = async (database: D1Database, workosUserId: string): Promise<void> => {
	await database.batch([
		...forgetSubmitterStatements(database, workosUserId),
		// A household deletion that moved no money is not a billing record.
		database
			.prepare(
				`UPDATE household_deletion_requests SET requester_user_id = ''
				 WHERE requester_user_id = ? AND stripe_cancellation_id IS NULL`
			)
			.bind(workosUserId),
		// A place stays taken for the other person. Once both are gone, the record goes too.
		database
			.prepare(
				`DELETE FROM referrals WHERE joined_at IS NOT NULL AND (
				  (inviter_user_id = ?1 AND invited_user_id IS NULL)
				  OR (invited_user_id = ?1 AND inviter_user_id IS NULL))`
			)
			.bind(workosUserId),
		database.prepare('DELETE FROM users WHERE workos_user_id = ?').bind(workosUserId),
		database
			.prepare('DELETE FROM account_deletion_requests WHERE workos_user_id = ?')
			.bind(workosUserId)
	]);
};

/**
 * Deletes the accounts whose 30 days are over. Every step finds only what is left to do, so a purge
 * that stopped anywhere continues on the next run. One failing account never holds up the others.
 */
export const purgeDeletedAccounts = async (input: {
	database: D1Database;
	stripe: Stripe;
	identity: AccountPurgeIdentity;
	now: string;
	accountLimit?: number;
	rowBatchSize?: number;
}): Promise<{ purged: number; pending: number; failed: number }> => {
	const { database, now } = input;
	const rowLimit = input.rowBatchSize ?? 5_000;
	// Once claimed, an account can no longer be restored.
	await database
		.prepare(
			`UPDATE account_deletion_requests SET state = 'purging'
			 WHERE state = 'recoverable' AND recoverable_until <= ?`
		)
		.bind(now)
		.run();
	const claimed = await queryAll<{ workos_user_id: string }>(
		database,
		`SELECT workos_user_id FROM account_deletion_requests WHERE state = 'purging'
		 ORDER BY recoverable_until, workos_user_id LIMIT ?`,
		input.accountLimit ?? 10
	);
	const result = { purged: 0, pending: 0, failed: 0 };
	for (const { workos_user_id: workosUserId } of claimed) {
		try {
			await deleteStripeCustomers(input.stripe, database, input.identity, workosUserId, now);
			// WorkOS goes before D1, so no other member's refresh can bring the membership back.
			await input.identity.deleteUser(workosUserId);
			await leaveHouseholds(database, input.identity, workosUserId, now);
			const deleted = await deleteInOrder(
				database,
				ACCOUNT_PURGE_STATEMENTS,
				workosUserId,
				rowLimit
			);
			if (deleted >= rowLimit) {
				result.pending += 1;
				continue;
			}
			await finishPurge(database, workosUserId);
			result.purged += 1;
		} catch (cause) {
			result.failed += 1;
			console.error(
				JSON.stringify({
					event: 'account_purge_failed',
					error: cause instanceof Error ? cause.name : 'UnknownError'
				})
			);
		}
	}
	return result;
};
