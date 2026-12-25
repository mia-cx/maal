import { and, eq, gte, or } from 'drizzle-orm';

import { BILLING_GRACE_DAYS } from '$lib/domain/billing/capability.js';
import type { StripeSubscriptionStatus } from '$lib/domain/billing/contracts.js';
import { pendingAccountDeletion } from '$lib/server/account-deletion/status.js';
import { getDb } from '$lib/server/db/index.js';
import {
	billingSubscriptions,
	billingTrialClaims,
	householdDeletionRequests,
	householdMemberships,
	households,
	stripeEvents
} from '$lib/server/db/schema/index.js';
import { assertStatement, type CommitGuard } from '$lib/server/sync/d1-snapshot.js';
import { guardsHold } from '$lib/server/sync/owned-rows.js';

import {
	STILL_REFERENCED_SQL,
	WAITS_FOR_SQL,
	isSynced,
	releasePurgedReferences
} from './purge-references.js';

export type BillingSubscriptionRow = typeof billingSubscriptions.$inferSelect;
export type BillingTrialClaimRow = typeof billingTrialClaims.$inferSelect;
export type HouseholdDeletionRow = typeof householdDeletionRequests.$inferSelect;

export interface SubscriptionProjectionWrite {
	readonly householdId: string;
	readonly stripeCustomerId: string;
	readonly stripeSubscriptionId: string;
	readonly stripePriceId: string;
	readonly subscriberUserId: string | null;
	readonly status: StripeSubscriptionStatus;
	readonly currentPeriodEnd: string;
	readonly cancelAtPeriodEnd: boolean;
	readonly interruptionStartedAt: string | null;
	readonly graceUntil: string | null;
	readonly lastSuccessfulPaymentAt: string | null;
	readonly eventId: string;
	readonly eventCreatedAt: string;
}

const HOUSEHOLD_PURGE_CLAIM_CODE = 'purge_claimed';
const HOUSEHOLD_PURGE_WAIT_CODE = 'purge_waiting';
/** The codes of a request that the nightly purge has taken up: not tried in full yet, or waiting. */
export const HOUSEHOLD_PURGE_CODES: readonly (string | null)[] = [
	HOUSEHOLD_PURGE_CLAIM_CODE,
	HOUSEHOLD_PURGE_WAIT_CODE
];
const PURGE_TAKEN_UP_SQL = `state = 'requested'
	AND safe_error_code IN ('${HOUSEHOLD_PURGE_CLAIM_CODE}', '${HOUSEHOLD_PURGE_WAIT_CODE}')`;

const HOUSEHOLD_PURGE_STATEMENTS = [
	`DELETE FROM meal_instruction_events WHERE rowid IN (
		SELECT event.rowid FROM meal_instruction_events event
		JOIN meal_instructions instruction ON instruction.id = event.meal_instruction_id
		JOIN meals meal ON meal.id = instruction.meal_id
		WHERE meal.household_id = ?1 ORDER BY event.rowid LIMIT ?2
	)`,
	...[
		'meal_appliance_requirements',
		'meal_classifications',
		'meal_ingredients',
		'meal_instructions',
		'meal_media',
		'meal_nutrition_facts'
	].map(
		(table) =>
			`DELETE FROM ${table} WHERE rowid IN (
				SELECT child.rowid FROM ${table} child JOIN meals meal ON meal.id = child.meal_id
				WHERE meal.household_id = ?1 ORDER BY child.rowid LIMIT ?2
			)`
	),
	`DELETE FROM meal_check_ins WHERE rowid IN (
		SELECT check_in.rowid FROM meal_check_ins check_in
		WHERE check_in.household_id = ?1 OR check_in.meal_id IN (
			SELECT id FROM meals WHERE household_id = ?1
		) ORDER BY check_in.rowid LIMIT ?2
	)`,
	...[
		'meals',
		'household_appliances',
		'household_invites',
		'household_membership_mutation_locks',
		'household_food_display_overrides',
		'household_unit_display_overrides',
		'food_weights',
		'unit_aliases',
		'mcp_key_households',
		'billing_subscriptions'
	].map(
		(table) =>
			`DELETE FROM ${table} WHERE rowid IN (
				SELECT rowid FROM ${table} WHERE household_id = ?1 ORDER BY rowid LIMIT ?2
			)`
	),
	// `releasePurgedReferences` takes the units out of everything that syncs. This is for a row that
	// doesn't. An amount in a step can't lose its unit, so the step keeps only its text.
	...(['recipe', 'meal'] as const).map(
		(owner) =>
			`DELETE FROM ${owner}_instruction_events WHERE rowid IN (
				SELECT event.rowid FROM ${owner}_instruction_events event
				JOIN ${owner}_instructions step ON step.id = event.${owner}_instruction_id
				JOIN ${owner}s a ON a.id = step.${owner}_id
				WHERE event.unit_id IN (SELECT id FROM units WHERE household_id = ?1)
				AND NOT ${isSynced(owner)} ORDER BY event.rowid LIMIT ?2
			)`
	),
	// The ID of a food stays, without anything the household said about it: a person's preference can
	// still name it, also one that a device sends later. The names and members go after it: a preference
	// saved until then gets its food's name from them.
	`UPDATE foods SET household_id = NULL, status = 'in_review', merged_into_id = NULL,
	  default_measure_unit_id = NULL, default_measure_base_unit_id = NULL,
	  deleted_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
	 WHERE rowid IN (
		SELECT rowid FROM foods WHERE household_id = ?1 ORDER BY rowid LIMIT ?2
	) AND NOT ${STILL_REFERENCED_SQL}`,
	...['food_aliases', 'household_memberships'].map(
		(table) =>
			`DELETE FROM ${table} WHERE rowid IN (
				SELECT rowid FROM ${table} WHERE household_id = ?1 ORDER BY rowid LIMIT ?2
			) AND NOT ${STILL_REFERENCED_SQL}`
	),
	// Deleting these clears them wherever they are used, which no device would hear of. A unit goes
	// before the unit it is based on.
	`DELETE FROM units WHERE rowid IN (
		SELECT rowid FROM units WHERE household_id = ?1 ORDER BY id = base_unit_id, rowid LIMIT ?2
	) AND NOT ${STILL_REFERENCED_SQL}`,
	...[
		'sync_mutation_receipts',
		'sync_changes',
		'sync_entity_versions',
		'sync_tombstones',
		'sync_scope_state'
	].map(
		(table) =>
			`DELETE FROM ${table} WHERE rowid IN (
				SELECT rowid FROM ${table}
				WHERE audience_kind = 'household' AND audience_id = ?1 ORDER BY rowid LIMIT ?2
			)`
	)
] as const;

const boundedSize = (size: number, maximum = 500): number => {
	if (!Number.isSafeInteger(size) || size < 1 || size > maximum) {
		throw new TypeError(`Household purge batch size must be between 1 and ${maximum}.`);
	}
	return size;
};

/** The most rows one purge deletes per run. */
export const MAX_PURGE_ROWS = 5_000;

/**
 * Runs purge statements in order, each binding `id` and a row limit, until `limit` rows are gone.
 * Fewer deleted rows than `limit` means nothing is left.
 */
export const deleteInOrder = async (
	database: D1Database,
	statements: readonly string[],
	id: string,
	limit: number
): Promise<number> => {
	let deleted = 0;
	for (const statement of statements) {
		const result = await database
			.prepare(statement)
			.bind(id, limit - deleted)
			.run();
		deleted += result.meta.changes;
		if (deleted === limit) break;
	}
	return deleted;
};

export class BillingRepository {
	constructor(readonly database: D1Database) {}

	async subscription(householdId: string): Promise<BillingSubscriptionRow | null> {
		return (
			(
				await getDb(this.database)
					.select()
					.from(billingSubscriptions)
					.where(eq(billingSubscriptions.householdId, householdId))
					.limit(1)
			)[0] ?? null
		);
	}

	async subscriptionByStripeId(subscriptionId: string): Promise<BillingSubscriptionRow | null> {
		return (
			(
				await getDb(this.database)
					.select()
					.from(billingSubscriptions)
					.where(eq(billingSubscriptions.stripeSubscriptionId, subscriptionId))
					.limit(1)
			)[0] ?? null
		);
	}

	async trialClaimAvailability(
		workosUserId: string,
		householdId?: string
	): Promise<'available' | 'user_already_claimed' | 'household_already_claimed'> {
		const rows = await getDb(this.database)
			.select({
				workosUserId: billingTrialClaims.workosUserId,
				householdId: billingTrialClaims.householdId
			})
			.from(billingTrialClaims)
			.where(
				householdId === undefined
					? eq(billingTrialClaims.workosUserId, workosUserId)
					: or(
							eq(billingTrialClaims.workosUserId, workosUserId),
							eq(billingTrialClaims.householdId, householdId)
						)
			);
		if (rows.some((row) => row.workosUserId === workosUserId)) return 'user_already_claimed';
		if (rows.some((row) => row.householdId === householdId)) return 'household_already_claimed';
		return 'available';
	}

	async reserveTrial(input: {
		id: string;
		workosUserId: string;
		householdId: string;
		reservedAt: string;
	}): Promise<void> {
		await getDb(this.database)
			.insert(billingTrialClaims)
			.values({
				...input,
				state: 'reserved',
				updatedAt: input.reservedAt
			});
	}

	async abandonTrialReservation(id: string): Promise<void> {
		await getDb(this.database)
			.delete(billingTrialClaims)
			.where(and(eq(billingTrialClaims.id, id), eq(billingTrialClaims.state, 'reserved')));
	}

	async recordTrialResources(input: {
		id: string;
		stripeCustomerId: string | null;
		stripeSubscriptionId: string | null;
		updatedAt: string;
	}): Promise<void> {
		await this.database
			.prepare(
				`UPDATE billing_trial_claims
				 SET stripe_customer_id = COALESCE(?, stripe_customer_id),
				     stripe_subscription_id = COALESCE(?, stripe_subscription_id), updated_at = ?
				 WHERE id = ? AND state = 'reserved'`
			)
			.bind(input.stripeCustomerId, input.stripeSubscriptionId, input.updatedAt, input.id)
			.run();
	}

	async staleTrialClaims(
		staleBefore: string,
		limit = 25
	): Promise<readonly BillingTrialClaimRow[]> {
		const size = boundedSize(limit);
		return (
			await this.database
				.prepare(
					`SELECT id, workos_user_id AS workosUserId, household_id AS householdId, state,
					 stripe_customer_id AS stripeCustomerId,
					 stripe_subscription_id AS stripeSubscriptionId, reserved_at AS reservedAt,
					 started_at AS startedAt, updated_at AS updatedAt
					 FROM billing_trial_claims
					 WHERE state IN ('reserved', 'rollback_pending') AND updated_at <= ?
					 ORDER BY updated_at, id LIMIT ?`
				)
				.bind(staleBefore, size)
				.all<BillingTrialClaimRow>()
		).results;
	}

	async releaseStaleTrialReservation(id: string, staleBefore: string): Promise<boolean> {
		const result = await this.database
			.prepare(
				`DELETE FROM billing_trial_claims
				 WHERE id = ? AND state = 'reserved' AND stripe_customer_id IS NULL
				 AND stripe_subscription_id IS NULL AND updated_at <= ?`
			)
			.bind(id, staleBefore)
			.run();
		return result.meta.changes > 0;
	}

	async releaseTrialClaimAfterRollback(id: string): Promise<boolean> {
		const result = await this.database
			.prepare(
				`DELETE FROM billing_trial_claims
				 WHERE id = ? AND state IN ('reserved', 'rollback_pending')
				 AND stripe_subscription_id IS NULL`
			)
			.bind(id)
			.run();
		return result.meta.changes > 0;
	}

	async completeTrialRollback(id: string, resolvedAt: string): Promise<boolean> {
		const result = await this.database
			.prepare(
				`UPDATE billing_trial_claims
				 SET state = 'started', started_at = COALESCE(started_at, reserved_at), updated_at = ?
				 WHERE id = ? AND state IN ('reserved', 'rollback_pending')
				 AND stripe_subscription_id IS NOT NULL`
			)
			.bind(resolvedAt, id)
			.run();
		return result.meta.changes > 0;
	}

	async markTrialRollbackPending(input: {
		id: string;
		stripeCustomerId: string | null;
		stripeSubscriptionId: string | null;
		updatedAt: string;
	}): Promise<void> {
		await getDb(this.database)
			.update(billingTrialClaims)
			.set({
				state: 'rollback_pending',
				stripeCustomerId: input.stripeCustomerId,
				stripeSubscriptionId: input.stripeSubscriptionId,
				updatedAt: input.updatedAt
			})
			.where(eq(billingTrialClaims.id, input.id));
	}

	async commitStartedTrial(input: {
		claimId: string;
		startedAt: string;
		projection: SubscriptionProjectionWrite;
	}): Promise<void> {
		const p = input.projection;
		await this.database.batch([
			this.database
				.prepare(
					`UPDATE billing_trial_claims SET state = 'started', stripe_customer_id = ?, stripe_subscription_id = ?, started_at = ?, updated_at = ? WHERE id = ?`
				)
				.bind(
					p.stripeCustomerId,
					p.stripeSubscriptionId,
					input.startedAt,
					input.startedAt,
					input.claimId
				),
			this.subscriptionUpsertStatement(p, input.startedAt, p.stripeSubscriptionId),
			this.auditStatement({
				idempotencyKey: `trial:${input.claimId}:started`,
				householdId: p.householdId,
				actorUserId: p.subscriberUserId,
				eventType: 'trial_started',
				occurredAt: input.startedAt,
				safeDetails: { subscriptionId: p.stripeSubscriptionId }
			})
		]);
	}

	async beginStripeEvent(input: {
		id: string;
		type: string;
		receivedAt: string;
	}): Promise<'acquired' | 'duplicate'> {
		await getDb(this.database)
			.insert(stripeEvents)
			.values({
				stripeEventId: input.id,
				type: input.type,
				state: 'pending',
				attempts: 0,
				receivedAt: input.receivedAt
			})
			.onConflictDoNothing();
		const existing = (
			await getDb(this.database)
				.select({ state: stripeEvents.state })
				.from(stripeEvents)
				.where(eq(stripeEvents.stripeEventId, input.id))
				.limit(1)
		)[0];
		if (existing?.state === 'processed') return 'duplicate';
		// Increment in SQLite so retries never race a read-modify-write cycle.
		await this.database
			.prepare(
				'UPDATE stripe_events SET attempts = attempts + 1, state = ? WHERE stripe_event_id = ?'
			)
			.bind('processing', input.id)
			.run();
		return 'acquired';
	}

	/**
	 * Marks an event processed without projecting it. Events that describe a subscription still
	 * record it — the interruption recompute reads event rows even when the projection was stale.
	 */
	async finishStripeEventWithoutProjection(
		eventId: string,
		processedAt: string,
		detail: {
			householdId: string | null;
			stripeSubscriptionId: string | null;
			stripeCreatedAt: string | null;
			eventStatus: StripeSubscriptionStatus | null;
		} = { householdId: null, stripeSubscriptionId: null, stripeCreatedAt: null, eventStatus: null }
	): Promise<void> {
		await this.database.batch([
			this.database
				.prepare(
					`UPDATE stripe_events SET state = 'processed', processed_at = ?, safe_error_code = NULL,
						stripe_subscription_id = ?, stripe_created_at = ?, event_status = ?
					 WHERE stripe_event_id = ?`
				)
				.bind(
					processedAt,
					detail.stripeSubscriptionId,
					detail.stripeCreatedAt,
					detail.eventStatus,
					eventId
				),
			...(detail.householdId && detail.stripeSubscriptionId
				? [this.interruptionRecomputeStatement(detail.householdId, detail.stripeSubscriptionId)]
				: [])
		]);
	}

	/**
	 * Applies one Stripe event. Pass `paidAt` (the paid event's Stripe creation time) for a
	 * successful invoice payment: it resets grace even when a newer event was projected first.
	 */
	async commitStripeProjection(
		eventId: string,
		projection: SubscriptionProjectionWrite,
		processedAt: string,
		paidAt: string | null = null,
		replacesEndedSubscriptionId?: string,
		eventStatus: StripeSubscriptionStatus | null = null
	): Promise<void> {
		await this.database.batch([
			this.subscriptionUpsertStatement(
				projection,
				processedAt,
				replacesEndedSubscriptionId ?? projection.stripeSubscriptionId
			),
			...(paidAt ? [this.paymentResetStatement(projection, paidAt)] : []),
			this.database
				.prepare(
					`UPDATE stripe_events SET state = 'processed', processed_at = ?, safe_error_code = NULL,
						stripe_subscription_id = ?, stripe_created_at = ?, event_status = ?
					 WHERE stripe_event_id = ?`
				)
				.bind(
					processedAt,
					projection.stripeSubscriptionId,
					projection.eventCreatedAt,
					eventStatus,
					eventId
				),
			this.interruptionRecomputeStatement(projection.householdId, projection.stripeSubscriptionId)
		]);
	}

	async failStripeEvent(eventId: string, safeErrorCode: string): Promise<void> {
		await this.database
			.prepare(
				`UPDATE stripe_events SET state = 'failed', safe_error_code = ? WHERE stripe_event_id = ?`
			)
			.bind(safeErrorCode, eventId)
			.run();
	}

	async transferBillingOwner(input: {
		householdId: string;
		currentUserId: string;
		newUserId: string;
		updatedAt: string;
	}): Promise<BillingSubscriptionRow | null> {
		const target = (
			await getDb(this.database)
				.select({ roleSlug: householdMemberships.roleSlug, status: householdMemberships.status })
				.from(householdMemberships)
				.where(
					and(
						eq(householdMemberships.householdId, input.householdId),
						eq(householdMemberships.workosUserId, input.newUserId)
					)
				)
				.limit(1)
		)[0];
		if (target?.status !== 'active' || target.roleSlug !== 'admin') return null;
		if (await pendingAccountDeletion(this.database, input.newUserId)) return null;
		const updated = await getDb(this.database)
			.update(billingSubscriptions)
			.set({ subscriberUserId: input.newUserId, updatedAt: input.updatedAt })
			.where(
				and(
					eq(billingSubscriptions.householdId, input.householdId),
					eq(billingSubscriptions.subscriberUserId, input.currentUserId)
				)
			)
			.returning();
		return updated[0] ?? null;
	}

	async householdExists(householdId: string): Promise<boolean> {
		return (
			(
				await getDb(this.database)
					.select({ householdId: households.householdId })
					.from(households)
					.where(eq(households.householdId, householdId))
					.limit(1)
			)[0] !== undefined
		);
	}

	async deletionRequest(householdId: string): Promise<HouseholdDeletionRow | null> {
		return (
			(
				await getDb(this.database)
					.select()
					.from(householdDeletionRequests)
					.where(eq(householdDeletionRequests.householdId, householdId))
					.limit(1)
			)[0] ?? null
		);
	}

	async deletionRequestByRefundId(refundId: string): Promise<HouseholdDeletionRow | null> {
		return (
			(
				await getDb(this.database)
					.select()
					.from(householdDeletionRequests)
					.where(eq(householdDeletionRequests.stripeRefundId, refundId))
					.limit(1)
			)[0] ?? null
		);
	}

	async outstandingDeletionRefunds(limit = 10): Promise<readonly HouseholdDeletionRow[]> {
		const size = boundedSize(limit);
		return (
			await getDb(this.database)
				.select()
				.from(householdDeletionRequests)
				.where(eq(householdDeletionRequests.state, 'refunding'))
				.limit(size)
		).filter(({ stripeRefundId }) => stripeRefundId !== null);
	}

	async upsertDeletionRequest(input: typeof householdDeletionRequests.$inferInsert): Promise<void> {
		await getDb(this.database).insert(householdDeletionRequests).values(input).onConflictDoUpdate({
			target: householdDeletionRequests.householdId,
			set: input
		});
	}

	async recoverHousehold(householdId: string, recoveredAt: string): Promise<boolean> {
		const rows = await getDb(this.database)
			.update(householdDeletionRequests)
			.set({ state: 'recovered', updatedAt: recoveredAt, safeErrorCode: null })
			.where(
				and(
					eq(householdDeletionRequests.householdId, householdId),
					eq(householdDeletionRequests.state, 'recoverable'),
					// SQLite compares canonical UTC instants lexicographically.
					gte(householdDeletionRequests.recoverableUntil, recoveredAt)
				)
			)
			.returning({ householdId: householdDeletionRequests.householdId });
		return rows.length > 0;
	}

	async claimExpiredRecoverableHouseholds(now: string, limit = 10): Promise<string[]> {
		const size = boundedSize(limit);
		const rows = await this.database
			.prepare(
				`UPDATE household_deletion_requests
				 SET state = 'requested', safe_error_code = ?, updated_at = ?
				 WHERE household_id IN (
				  SELECT household_id FROM household_deletion_requests
				  WHERE state = 'recoverable' AND recoverable_until <= ?
				  ORDER BY recoverable_until, household_id LIMIT ?
				 ) RETURNING household_id`
			)
			.bind(HOUSEHOLD_PURGE_CLAIM_CODE, now, now, size)
			.all<{ household_id: string }>();
		return rows.results.map(({ household_id }) => household_id);
	}

	/** Hands a household whose last member deleted their account straight to the purge. */
	async claimHouseholdPurge(
		householdId: string,
		requesterUserId: string,
		now: string
	): Promise<void> {
		await this.database
			.prepare(
				`INSERT INTO household_deletion_requests
				 (household_id, requester_user_id, state, requested_at, recoverable_until,
				  safe_error_code, updated_at)
				 VALUES (?1, ?2, 'requested', ?3, ?3, ?4, ?3)
				 ON CONFLICT(household_id) DO UPDATE SET state = excluded.state,
				  recoverable_until = excluded.recoverable_until,
				  safe_error_code = excluded.safe_error_code, updated_at = excluded.updated_at`
			)
			.bind(householdId, requesterUserId, now, HOUSEHOLD_PURGE_CLAIM_CODE)
			.run();
	}

	/** Households that wait go last, the one tried longest ago first, so they never hold up the others. */
	async claimedHouseholdPurges(now: string, limit = 10): Promise<string[]> {
		const size = boundedSize(limit);
		return (
			await this.database
				.prepare(
					`SELECT household_id FROM household_deletion_requests
					 WHERE ${PURGE_TAKEN_UP_SQL} AND recoverable_until <= ?1
					 ORDER BY safe_error_code = ?2, CASE safe_error_code WHEN ?2 THEN updated_at END,
					  recoverable_until, household_id LIMIT ?3`
				)
				.bind(now, HOUSEHOLD_PURGE_WAIT_CODE, size)
				.all<{ household_id: string }>()
		).results.map(({ household_id }) => household_id);
	}

	/** Lets a household's purge go on another night, behind the others, and logs what it waits for. */
	private async waitWithPurge(householdId: string, now: string): Promise<void> {
		const waiting = await this.database
			.prepare(
				`SELECT recoverable_until AS since, ${WAITS_FOR_SQL} FROM household_deletion_requests
				 WHERE household_id = ?1`
			)
			.bind(householdId)
			.first();
		await this.database
			.prepare(
				`UPDATE household_deletion_requests SET safe_error_code = ?, updated_at = ?
				 WHERE household_id = ? AND ${PURGE_TAKEN_UP_SQL}`
			)
			.bind(HOUSEHOLD_PURGE_WAIT_CODE, now, householdId)
			.run();
		console.warn(JSON.stringify({ event: 'household_purge_waits', householdId, ...waiting }));
	}

	async purgeHouseholdContentBatch(
		householdId: string,
		purgedAt: string,
		batchSize = 100
	): Promise<{ complete: boolean; rowsDeleted: number }> {
		const size = boundedSize(batchSize, MAX_PURGE_ROWS);
		const claim = await this.database
			.prepare(
				`SELECT 1 AS present FROM household_deletion_requests
				 WHERE household_id = ? AND ${PURGE_TAKEN_UP_SQL} AND recoverable_until <= ?`
			)
			.bind(householdId, purgedAt)
			.first<{ present: number }>();
		if (!claim) return { complete: false, rowsDeleted: 0 };
		if (!(await releasePurgedReferences(this.database, householdId))) {
			await this.waitWithPurge(householdId, purgedAt);
			return { complete: false, rowsDeleted: 0 };
		}

		let rowsDeleted = await deleteInOrder(
			this.database,
			HOUSEHOLD_PURGE_STATEMENTS,
			householdId,
			size
		);
		if (rowsDeleted === size) return { complete: false, rowsDeleted };

		const detached = await this.database
			.prepare(
				`UPDATE recipes SET saved_from_household_id = NULL WHERE rowid IN (
				 SELECT a.rowid FROM recipes a WHERE a.saved_from_household_id = ?
				 AND NOT ${isSynced('recipe')} ORDER BY a.rowid LIMIT ?
				)`
			)
			.bind(householdId, size - rowsDeleted)
			.run();
		rowsDeleted += detached.meta.changes;
		if (rowsDeleted === size) return { complete: false, rowsDeleted };

		// An edit can use a food or unit again after they were taken out. Then the next night does it.
		const released: CommitGuard = { sql: STILL_REFERENCED_SQL, binds: [householdId], value: 0 };
		if (!(await guardsHold(this.database, [released]))) {
			await this.waitWithPurge(householdId, purgedAt);
			return { complete: false, rowsDeleted };
		}
		await this.database.batch([
			assertStatement(this.database, [released]),
			this.database.prepare('DELETE FROM households WHERE household_id = ?').bind(householdId),
			this.database
				.prepare(
					`UPDATE household_deletion_requests SET state = 'purged', purged_at = ?,
					 updated_at = ?, safe_error_code = NULL
					 WHERE household_id = ? AND ${PURGE_TAKEN_UP_SQL}`
				)
				.bind(purgedAt, purgedAt, householdId),
			this.auditStatement({
				idempotencyKey: `household:${householdId}:purged`,
				householdId,
				actorUserId: null,
				eventType: 'household_purged_after_recovery_window',
				occurredAt: purgedAt
			})
		]);
		return { complete: true, rowsDeleted };
	}

	/**
	 * Payer cleanups recorded by a billing-owner transfer whose detach never completed. The
	 * pending record's safe_details carry the Stripe customer and the original cutoff.
	 */
	async pendingPayerCleanups(limit = 10): Promise<
		readonly {
			idempotencyKey: string;
			householdId: string | null;
			safeDetails: string;
			occurredAt: string;
		}[]
	> {
		const size = boundedSize(limit);
		return (
			await this.database
				.prepare(
					`SELECT pending.idempotency_key AS idempotencyKey, pending.household_id AS householdId,
						pending.safe_details AS safeDetails, pending.occurred_at AS occurredAt
					 FROM billing_audit_events pending
					 WHERE pending.event_type = 'billing_payer_cleanup_pending'
					 AND NOT EXISTS (
						SELECT 1 FROM billing_audit_events done
						WHERE done.idempotency_key =
							'payer-cleanup-completed:' || substr(pending.idempotency_key, 15)
					 )
					 ORDER BY pending.occurred_at, pending.idempotency_key LIMIT ?`
				)
				.bind(size)
				.all<{
					idempotencyKey: string;
					householdId: string | null;
					safeDetails: string;
					occurredAt: string;
				}>()
		).results;
	}

	async audit(input: {
		idempotencyKey: string;
		householdId: string | null;
		actorUserId: string | null;
		eventType: string;
		occurredAt: string;
		safeDetails?: Readonly<Record<string, string | number | boolean | null>>;
	}): Promise<void> {
		await this.auditStatement(input).run();
	}

	/**
	 * A successful payment is a monotonic fact, so it applies outside the event-recency guard: the
	 * payment timestamp only moves forward, and an open row drops an interruption it ended.
	 * Interrupted rows provisionally restart an ended window at payment time; the recompute
	 * later in the same batch replaces it with recorded failure evidence when available.
	 */
	private paymentResetStatement(
		projection: SubscriptionProjectionWrite,
		paidAt: string
	): D1PreparedStatement {
		return this.database
			.prepare(
				`UPDATE billing_subscriptions SET
					last_successful_payment_at = MAX(COALESCE(last_successful_payment_at, ?1), ?1),
					interruption_started_at = CASE
						WHEN status IN ('past_due', 'paused') THEN CASE
							WHEN interruption_started_at > ?1 THEN interruption_started_at
							ELSE ?1 END
						WHEN interruption_started_at IS NULL OR interruption_started_at > ?1
							THEN interruption_started_at
						ELSE NULL END,
					grace_until = CASE
						WHEN status IN ('past_due', 'paused') THEN CASE
							WHEN interruption_started_at > ?1 THEN grace_until
							ELSE strftime('%Y-%m-%dT%H:%M:%fZ', ?1, '+${BILLING_GRACE_DAYS} days') END
						WHEN interruption_started_at IS NULL OR interruption_started_at > ?1 THEN grace_until
						ELSE NULL END
				 WHERE household_id = ?2 AND stripe_subscription_id = ?3`
			)
			.bind(paidAt, projection.householdId, projection.stripeSubscriptionId);
	}

	/**
	 * Derives the interruption window purely from recorded facts: the first processed event after
	 * the last successful payment that reported the subscription interrupted. Runs last in every
	 * batch that writes an event row, so ordering cannot matter — a stale snapshot landing after
	 * the payment it precedes still back-dates the window to the first failure. When no
	 * interrupted event is recorded yet, an interruption at or before the last payment is over:
	 * the window opens provisionally at that payment until the next failure lands. Open rows are
	 * left alone; a payment clears their stale interruption.
	 */
	private interruptionRecomputeStatement(
		householdId: string,
		stripeSubscriptionId: string
	): D1PreparedStatement {
		const firstFailureAfterPayment = `(SELECT MIN(stripe_created_at) FROM stripe_events
							WHERE stripe_subscription_id = ?2 AND state = 'processed'
								AND event_status IN ('past_due', 'paused')
								AND stripe_created_at > COALESCE(
									billing_subscriptions.last_successful_payment_at, ''))`;
		const fallbackStart = `CASE
							WHEN interruption_started_at IS NULL
								OR interruption_started_at <= COALESCE(
									billing_subscriptions.last_successful_payment_at, '')
								THEN billing_subscriptions.last_successful_payment_at
							ELSE interruption_started_at END`;
		return this.database
			.prepare(
				`UPDATE billing_subscriptions SET
					interruption_started_at = COALESCE(
						${firstFailureAfterPayment},
						${fallbackStart}),
					grace_until = strftime('%Y-%m-%dT%H:%M:%fZ',
						COALESCE(
							${firstFailureAfterPayment},
							${fallbackStart}),
						'+${BILLING_GRACE_DAYS} days')
				 WHERE household_id = ?1 AND stripe_subscription_id = ?2
					AND status IN ('past_due', 'paused')`
			)
			.bind(householdId, stripeSubscriptionId);
	}

	private subscriptionUpsertStatement(
		projection: SubscriptionProjectionWrite,
		updatedAt: string,
		replacedSubscriptionId: string
	): D1PreparedStatement {
		return this.database
			.prepare(
				`INSERT INTO billing_subscriptions (
					household_id, stripe_customer_id, stripe_subscription_id, stripe_price_id,
					subscriber_user_id, status, current_period_end, cancel_at_period_end,
					interruption_started_at, grace_until, last_successful_payment_at,
					last_stripe_event_created_at, last_stripe_event_id, updated_at
				) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
				ON CONFLICT(household_id) DO UPDATE SET
					stripe_customer_id = excluded.stripe_customer_id,
					stripe_subscription_id = excluded.stripe_subscription_id,
					stripe_price_id = excluded.stripe_price_id,
					subscriber_user_id = COALESCE(excluded.subscriber_user_id, billing_subscriptions.subscriber_user_id),
					status = excluded.status,
					current_period_end = excluded.current_period_end,
					cancel_at_period_end = excluded.cancel_at_period_end,
					interruption_started_at = excluded.interruption_started_at,
					grace_until = excluded.grace_until,
					-- A payment is a monotonic fact: a projection built from a pre-payment read
					-- can never roll the timestamp back.
					last_successful_payment_at = MAX(
						COALESCE(billing_subscriptions.last_successful_payment_at, excluded.last_successful_payment_at),
						COALESCE(excluded.last_successful_payment_at, billing_subscriptions.last_successful_payment_at)),
					last_stripe_event_created_at = excluded.last_stripe_event_created_at,
					last_stripe_event_id = excluded.last_stripe_event_id,
					updated_at = excluded.updated_at
				-- One subscription per household: a superseded one never overwrites the current row
				-- unless the current subscription has ended, or Stripe confirmed it ended and the
				-- webhook caller marked this projection as its replacement.
				WHERE (billing_subscriptions.stripe_subscription_id = excluded.stripe_subscription_id
					OR billing_subscriptions.status IN ('canceled', 'incomplete_expired')
					OR billing_subscriptions.stripe_subscription_id = ?)
				AND (billing_subscriptions.last_stripe_event_created_at IS NULL
					OR excluded.last_stripe_event_created_at > billing_subscriptions.last_stripe_event_created_at
					OR (excluded.last_stripe_event_created_at = billing_subscriptions.last_stripe_event_created_at
						AND excluded.updated_at > billing_subscriptions.updated_at)
					OR (excluded.last_stripe_event_created_at = billing_subscriptions.last_stripe_event_created_at
						AND excluded.updated_at = billing_subscriptions.updated_at
						AND (
							CASE excluded.status
								WHEN 'active' THEN 0 WHEN 'trialing' THEN 0
								WHEN 'past_due' THEN 1 WHEN 'paused' THEN 1 ELSE 2 END
							>
							CASE billing_subscriptions.status
								WHEN 'active' THEN 0 WHEN 'trialing' THEN 0
								WHEN 'past_due' THEN 1 WHEN 'paused' THEN 1 ELSE 2 END
							OR (
								CASE excluded.status
									WHEN 'active' THEN 0 WHEN 'trialing' THEN 0
									WHEN 'past_due' THEN 1 WHEN 'paused' THEN 1 ELSE 2 END
								=
								CASE billing_subscriptions.status
									WHEN 'active' THEN 0 WHEN 'trialing' THEN 0
									WHEN 'past_due' THEN 1 WHEN 'paused' THEN 1 ELSE 2 END
								AND excluded.last_stripe_event_id > COALESCE(billing_subscriptions.last_stripe_event_id, '')
							)
						)))`
			)
			.bind(
				projection.householdId,
				projection.stripeCustomerId,
				projection.stripeSubscriptionId,
				projection.stripePriceId,
				projection.subscriberUserId,
				projection.status,
				projection.currentPeriodEnd,
				projection.cancelAtPeriodEnd ? 1 : 0,
				projection.interruptionStartedAt,
				projection.graceUntil,
				projection.lastSuccessfulPaymentAt,
				projection.eventCreatedAt,
				projection.eventId,
				updatedAt,
				replacedSubscriptionId
			);
	}

	private auditStatement(input: {
		idempotencyKey: string;
		householdId: string | null;
		actorUserId: string | null;
		eventType: string;
		occurredAt: string;
		safeDetails?: Readonly<Record<string, string | number | boolean | null>>;
	}): D1PreparedStatement {
		return this.database
			.prepare(
				`INSERT INTO billing_audit_events (id, idempotency_key, household_id, actor_user_id, event_type, safe_details, occurred_at)
				 VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(idempotency_key) DO NOTHING`
			)
			.bind(
				crypto.randomUUID(),
				input.idempotencyKey,
				input.householdId,
				input.actorUserId,
				input.eventType,
				JSON.stringify(input.safeDetails ?? {}),
				input.occurredAt
			);
	}
}
