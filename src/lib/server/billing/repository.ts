import { and, eq, gte, or } from 'drizzle-orm';

import { BILLING_GRACE_DAYS } from '$lib/domain/billing/capability.js';
import type { PlansOutOfReach, StripeSubscriptionStatus } from '$lib/domain/billing/contracts.js';
import { canWithdraw } from '$lib/domain/billing/withdrawal.js';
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

import { forgetSavedFrom } from './purge-references.js';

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
	readonly scheduledPriceId: string | null;
	readonly interruptionStartedAt: string | null;
	readonly graceUntil: string | null;
	readonly lastSuccessfulPaymentAt: string | null;
	readonly eventId: string;
	readonly eventCreatedAt: string;
}

/** Someone's statement that they withdraw from a plan, kept as a `billing_audit_events` row. */
export interface Withdrawal {
	readonly subscriptionId: string;
	readonly householdId: string;
	readonly submittedAt: string;
	/** When the first payment that goes back was made, in seconds; `null` when nothing was paid yet. */
	readonly refundFrom: number | null;
}

/** A payment for a household that already had a plan, kept as a `billing_audit_events` row. */
export interface DoublePayment {
	readonly subscriptionId: string;
	readonly householdId: string;
	/** The plan the household had, and keeps. */
	readonly planSubscriptionId: string;
	readonly foundAt: string;
}

/** A household's plan that another subscription may replace, as D1 showed it when that was decided. */
export interface ReplacedPlan {
	readonly subscriptionId: string;
	readonly status: StripeSubscriptionStatus;
}

const PLAN_PREFIX = 'plan:';
const DOUBLE_PAYMENT_PREFIX = 'double-payment:';
const DOUBLE_PAYMENT_SETTLED_PREFIX = 'double-payment-settled:';
const DOUBLE_PAYMENT_REFUND_PREFIX = 'double-payment-refund:';
const WITHDRAWAL_PREFIX = 'withdrawal:';
const WITHDRAWAL_SETTLED_PREFIX = 'withdrawal-settled:';
const WITHDRAWAL_LATE_REFUND_PREFIX = 'withdrawal-late-refund:';
const CUSTOMER_DELETION_PREFIX = 'customer-deletion:';

/** After this many withdrawals that paid money back, a person or household starts no new plan. */
const MAX_REFUNDS = 2;

/** Who wants to start a plan, and where. */
export interface PlanStarter {
	readonly workosUserId: string;
	/** Left out while there is no household yet. */
	readonly householdId?: string | undefined;
	/** The day up to which refunds don't count for them. See `refundsForgivenOn` in `grants.ts`. */
	readonly refundsForgivenOn?: string | undefined;
}

interface AuditRow {
	readonly idempotencyKey: string;
	readonly householdId: string | null;
	readonly safeDetails: string;
	readonly occurredAt: string;
}

const withdrawalFrom = (row: AuditRow): Withdrawal => ({
	subscriptionId: row.idempotencyKey.slice(WITHDRAWAL_PREFIX.length),
	householdId: row.householdId!,
	submittedAt: row.occurredAt,
	refundFrom: (JSON.parse(row.safeDetails) as Pick<Withdrawal, 'refundFrom'>).refundFrom
});

const doublePaymentFrom = (row: AuditRow): DoublePayment => ({
	subscriptionId: row.idempotencyKey.slice(DOUBLE_PAYMENT_PREFIX.length),
	householdId: row.householdId!,
	planSubscriptionId: (JSON.parse(row.safeDetails) as Pick<DoublePayment, 'planSubscriptionId'>)
		.planSubscriptionId,
	foundAt: row.occurredAt
});

/** The code of a request that the nightly purge has taken up. */
export const HOUSEHOLD_PURGE_CLAIM_CODE = 'purge_claimed';
const PURGE_TAKEN_UP_SQL = `state = 'requested' AND safe_error_code = '${HOUSEHOLD_PURGE_CLAIM_CODE}'`;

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
	// A deleted row takes the rows about it along, which also count. So names go before their food,
	// a unit before the unit it is based on, and a correction or merged food before what it names.
	`DELETE FROM food_aliases WHERE rowid IN (
		SELECT rowid FROM food_aliases WHERE household_id = ?1
		ORDER BY corrects_id IS NULL, rowid LIMIT ?2
	)`,
	`DELETE FROM foods WHERE rowid IN (
		SELECT rowid FROM foods WHERE household_id = ?1
		ORDER BY corrects_id IS NULL, merged_into_id IS NULL, rowid LIMIT ?2
	)`,
	`DELETE FROM units WHERE rowid IN (
		SELECT rowid FROM units WHERE household_id = ?1
		ORDER BY id = base_unit_id, corrects_id IS NULL, rowid LIMIT ?2
	)`,
	`DELETE FROM household_memberships WHERE rowid IN (
		SELECT rowid FROM household_memberships WHERE household_id = ?1 ORDER BY rowid LIMIT ?2
	)`,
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
 * Fewer deleted rows than `limit` means nothing is left. D1 also counts what a foreign key deletes or
 * clears along with a row, so it can be a few more.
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
		if (deleted >= limit) break;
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

	/** Whether someone pays for a plan they can still withdraw from, wherever they find the button. */
	async paysForPlan(workosUserId: string, now: string): Promise<boolean> {
		const { results } = await this.database
			.prepare(
				`SELECT status AS stripeStatus, withdrawal_until AS withdrawalUntil
				 FROM billing_subscriptions WHERE subscriber_user_id = ?`
			)
			.bind(workosUserId)
			.all<{ stripeStatus: StripeSubscriptionStatus; withdrawalUntil: string | null }>();
		return results.some((plan) => canWithdraw(plan, Date.parse(now)));
	}

	/**
	 * The plans someone pays for and can still withdraw from, when nothing brings them to the plan page:
	 * they don't manage the household, they left it, or their account is being deleted.
	 */
	async plansOutOfReach(workosUserId: string, now: string): Promise<PlansOutOfReach['plans']> {
		const { results } = await this.database
			.prepare(
				`SELECT plan.household_id AS householdId, household.name AS householdName,
					plan.status AS stripeStatus, plan.withdrawal_until AS withdrawalUntil
				 FROM billing_subscriptions plan
				 JOIN households household ON household.household_id = plan.household_id
				 WHERE plan.subscriber_user_id = ?1
				 AND (NOT EXISTS (
					SELECT 1 FROM household_memberships member, json_each(member.permissions) permission
					WHERE member.household_id = plan.household_id AND member.workos_user_id = ?1
					AND member.status = 'active' AND permission.value = 'households:write'
				 ) OR EXISTS (SELECT 1 FROM account_deletion_requests WHERE workos_user_id = ?1))
				 ORDER BY household.name`
			)
			.bind(workosUserId)
			.all<{
				householdId: string;
				householdName: string;
				stripeStatus: StripeSubscriptionStatus;
				withdrawalUntil: `${string}Z` | null;
			}>();
		return results
			.map(({ withdrawalUntil, ...plan }) => ({
				...plan,
				...(withdrawalUntil ? { withdrawalUntil } : {})
			}))
			.filter((plan) => canWithdraw(plan, Date.parse(now)));
	}

	/**
	 * Whether the person or the household already got their money back too often to start a plan. Every
	 * withdrawal counts from the moment it is submitted, so also one that deleting a household made. One
	 * from before anything was paid doesn't, unless a payment that was on its way still went back.
	 *
	 * Someone who paid and then handed the plan over got the money too, so it counts for them as well.
	 */
	async refusesNewPlan({
		workosUserId,
		householdId,
		refundsForgivenOn
	}: PlanStarter): Promise<boolean> {
		const refunds = await this.database
			.prepare(
				`SELECT
					COUNT(CASE WHEN household_id = ?2 THEN 1 END) AS household,
					COUNT(CASE WHEN actor_user_id = ?1 OR EXISTS (
						SELECT 1 FROM billing_audit_events transfer
						WHERE transfer.idempotency_key >= 'transfer:' || subscription_id || ':'
						AND transfer.idempotency_key < 'transfer:' || subscription_id || ';'
						AND transfer.actor_user_id = ?1
						AND unixepoch(transfer.occurred_at) >= refund_from
					) THEN 1 END) AS person
				 FROM (
					SELECT household_id, actor_user_id, occurred_at,
						substr(idempotency_key, ${WITHDRAWAL_PREFIX.length + 1}) AS subscription_id,
						json_extract(safe_details, '$.refundFrom') AS refund_from
					FROM billing_audit_events
					-- A fixed prefix, so the unique index finds the withdrawals without reading the rest.
					WHERE idempotency_key GLOB '${WITHDRAWAL_PREFIX}*'
				 )
				 WHERE substr(occurred_at, 1, 10) > ?3
				 AND (refund_from IS NOT NULL OR EXISTS (
					SELECT 1 FROM billing_audit_events late
					WHERE late.idempotency_key = '${WITHDRAWAL_LATE_REFUND_PREFIX}' || subscription_id
				 ))`
			)
			.bind(workosUserId, householdId ?? null, refundsForgivenOn ?? '')
			.first<{ household: number; person: number }>();
		return Math.max(refunds!.household, refunds!.person) >= MAX_REFUNDS;
	}

	/** Whether this person can start a trial here. A trial starts a plan, so refunds count too. */
	async trialClaimAvailability(
		workosUserId: string,
		householdId?: string,
		refundsForgivenOn?: string
	): Promise<
		'available' | 'user_already_claimed' | 'household_already_claimed' | 'refunded_twice'
	> {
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
		return (await this.refusesNewPlan({ workosUserId, householdId, refundsForgivenOn }))
			? 'refunded_twice'
			: 'available';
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
			...this.planStatements(p, input.startedAt),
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

	/** Stores what Stripe answered to a change that Maal itself made. */
	async commitLiveSubscription(
		projection: SubscriptionProjectionWrite,
		readAt: string
	): Promise<void> {
		await this.database.batch(this.planStatements(projection, readAt));
	}

	/** Keeps the first statement when two arrive together, and returns the one that counts. */
	async recordWithdrawal(withdrawal: Withdrawal, actorUserId: string | null): Promise<Withdrawal> {
		await this.audit({
			idempotencyKey: `${WITHDRAWAL_PREFIX}${withdrawal.subscriptionId}`,
			householdId: withdrawal.householdId,
			actorUserId,
			eventType: 'withdrawal_submitted',
			occurredAt: withdrawal.submittedAt,
			safeDetails: { refundFrom: withdrawal.refundFrom }
		});
		return (await this.withdrawal(withdrawal.subscriptionId))!;
	}

	async withdrawal(subscriptionId: string): Promise<Withdrawal | null> {
		const row = await this.auditRow(`${WITHDRAWAL_PREFIX}${subscriptionId}`);
		return row && withdrawalFrom(row);
	}

	async withdrawalIsSettled(subscriptionId: string): Promise<boolean> {
		return (await this.auditRow(`${WITHDRAWAL_SETTLED_PREFIX}${subscriptionId}`)) !== null;
	}

	private auditRow(idempotencyKey: string): Promise<AuditRow | null> {
		return this.database
			.prepare(
				`SELECT idempotency_key AS idempotencyKey, household_id AS householdId,
					safe_details AS safeDetails, occurred_at AS occurredAt
				 FROM billing_audit_events WHERE idempotency_key = ?`
			)
			.bind(idempotencyKey)
			.first<AuditRow>();
	}

	async pendingWithdrawals(limit = 10): Promise<readonly Withdrawal[]> {
		const rows = await this.unfinishedAudits(
			'withdrawal_submitted',
			WITHDRAWAL_PREFIX,
			WITHDRAWAL_SETTLED_PREFIX,
			limit
		);
		return rows.map(withdrawalFrom);
	}

	/** Records that the plan ended and the refunds were made, and closes the way to withdraw. */
	async finishWithdrawal(input: {
		withdrawal: Withdrawal;
		refund: { readonly amountMinor: number; readonly currency: string } | null;
		settledAt: string;
	}): Promise<void> {
		const { subscriptionId, householdId, submittedAt, refundFrom } = input.withdrawal;
		await this.database.batch([
			this.database
				.prepare(
					'UPDATE billing_subscriptions SET withdrawal_until = ? WHERE stripe_subscription_id = ?'
				)
				.bind(submittedAt, subscriptionId),
			this.auditStatement({
				idempotencyKey: `${WITHDRAWAL_SETTLED_PREFIX}${subscriptionId}`,
				householdId,
				actorUserId: null,
				eventType: 'withdrawal_settled',
				occurredAt: input.settledAt,
				safeDetails: {
					refundedAmountMinor: input.refund?.amountMinor ?? 0,
					currency: input.refund?.currency ?? null
				}
			}),
			// The statement says that nothing was paid, and stays as it was made.
			...(refundFrom === null && input.refund
				? [
						this.auditStatement({
							idempotencyKey: `${WITHDRAWAL_LATE_REFUND_PREFIX}${subscriptionId}`,
							householdId,
							actorUserId: null,
							eventType: 'withdrawal_refunded_late',
							occurredAt: input.settledAt,
							safeDetails: {
								refundedAmountMinor: input.refund.amountMinor,
								currency: input.refund.currency
							}
						})
					]
				: [])
		]);
	}

	/** Stripe's newest payment page for the household, whatever became of it. */
	async checkoutPage(householdId: string): Promise<string | null> {
		return (
			(
				await getDb(this.database)
					.select({ id: households.checkoutSessionId })
					.from(households)
					.where(eq(households.householdId, householdId))
					.limit(1)
			)[0]?.id ?? null
		);
	}

	/** Makes `next` the household's payment page, unless another request replaced `current` first. */
	async replaceCheckoutPage(
		householdId: string,
		current: string | null,
		next: string
	): Promise<boolean> {
		const result = await this.database
			.prepare(
				'UPDATE households SET checkout_session_id = ?1 WHERE household_id = ?2 AND checkout_session_id IS ?3'
			)
			.bind(next, householdId, current)
			.run();
		return result.meta.changes > 0;
	}

	/** Whether a household ever had this subscription as its plan. See `planStatements`. */
	async wasPlan(subscriptionId: string): Promise<boolean> {
		return (await this.auditRow(`${PLAN_PREFIX}${subscriptionId}`)) !== null;
	}

	/**
	 * Stores the decision that a payment is a double one, only while D1 still shows the plan it was
	 * compared with, that plan isn't about to end, and this subscription never was a plan. Keeps the
	 * first decision when two events arrive together. Returns the one that counts, or `null` when there
	 * is none.
	 */
	async recordDoublePayment(
		payment: DoublePayment,
		payerUserId: string | null
	): Promise<DoublePayment | null> {
		await this.database
			.prepare(
				`INSERT INTO billing_audit_events
				 (id, idempotency_key, household_id, actor_user_id, event_type, safe_details, occurred_at)
				 SELECT ?1, '${DOUBLE_PAYMENT_PREFIX}' || ?2, plan.household_id, ?3, 'double_payment_found', ?4, ?5
				 FROM billing_subscriptions plan
				 WHERE plan.household_id = ?6 AND plan.stripe_subscription_id = ?7
				 AND plan.stripe_subscription_id <> ?2
				 AND plan.status NOT IN ('canceled', 'incomplete_expired')
				 AND NOT EXISTS (
					SELECT 1 FROM billing_audit_events WHERE idempotency_key IN (
						'${PLAN_PREFIX}' || ?2,
						'${WITHDRAWAL_PREFIX}' || ?7,
						'${DOUBLE_PAYMENT_PREFIX}' || ?7
					)
				 )
				 ON CONFLICT(idempotency_key) DO NOTHING`
			)
			.bind(
				crypto.randomUUID(),
				payment.subscriptionId,
				payerUserId,
				JSON.stringify({ planSubscriptionId: payment.planSubscriptionId }),
				payment.foundAt,
				payment.householdId,
				payment.planSubscriptionId
			)
			.run();
		return this.doublePayment(payment.subscriptionId);
	}

	async doublePayment(subscriptionId: string): Promise<DoublePayment | null> {
		const row = await this.auditRow(`${DOUBLE_PAYMENT_PREFIX}${subscriptionId}`);
		return row && doublePaymentFrom(row);
	}

	async pendingDoublePayments(limit = 10): Promise<readonly DoublePayment[]> {
		const rows = await this.unfinishedAudits(
			'double_payment_found',
			DOUBLE_PAYMENT_PREFIX,
			DOUBLE_PAYMENT_SETTLED_PREFIX,
			limit
		);
		return rows.map(doublePaymentFrom);
	}

	/** Records that the second plan ended, and what went back, which can be known later. */
	async finishDoublePayment(input: {
		payment: DoublePayment;
		refund: { readonly amountMinor: number; readonly currency: string } | null;
		settledAt: string;
	}): Promise<void> {
		const { subscriptionId, householdId } = input.payment;
		const row = { householdId, actorUserId: null, occurredAt: input.settledAt };
		await this.database.batch([
			this.auditStatement({
				...row,
				idempotencyKey: `${DOUBLE_PAYMENT_SETTLED_PREFIX}${subscriptionId}`,
				eventType: 'double_payment_settled'
			}),
			...(input.refund
				? [
						this.auditStatement({
							...row,
							idempotencyKey: `${DOUBLE_PAYMENT_REFUND_PREFIX}${subscriptionId}`,
							eventType: 'double_payment_refunded',
							safeDetails: { ...input.refund }
						})
					]
				: [])
		]);
	}

	/** What this person got back because the household already had the plan it has now. */
	async paidBackForPlan(input: {
		householdId: string;
		workosUserId: string;
		planSubscriptionId: string;
	}): Promise<{ amountMinor: number; currency: string } | null> {
		const row = await this.database
			.prepare(
				`SELECT refund.safe_details AS details FROM billing_audit_events found
				 JOIN billing_audit_events refund ON refund.idempotency_key =
					'${DOUBLE_PAYMENT_REFUND_PREFIX}' || substr(found.idempotency_key, ${DOUBLE_PAYMENT_PREFIX.length + 1})
				 WHERE found.household_id = ?1 AND found.event_type = 'double_payment_found'
				 AND found.actor_user_id = ?2
				 AND json_extract(found.safe_details, '$.planSubscriptionId') = ?3
				 ORDER BY found.occurred_at DESC LIMIT 1`
			)
			.bind(input.householdId, input.workosUserId, input.planSubscriptionId)
			.first<{ details: string }>();
		return row && JSON.parse(row.details);
	}

	/**
	 * Applies one Stripe event. Pass `paidAt` (the paid event's Stripe creation time) for a
	 * successful invoice payment: it resets grace even when a newer event was projected first.
	 * `withdrawalUntil` is what that payment makes the last moment to withdraw. It only moves later.
	 *
	 * The event isn't done when a subscription that runs didn't get the household's row: the caller has
	 * to compare again, and Stripe has to send the event again when the Worker stops before that.
	 */
	async commitStripeProjection(
		eventId: string,
		projection: SubscriptionProjectionWrite,
		processedAt: string,
		paidAt: string | null = null,
		replaces?: ReplacedPlan,
		eventStatus: StripeSubscriptionStatus | null = null,
		withdrawalUntil: string | null = null
	): Promise<void> {
		await this.database.batch([
			...this.planStatements(projection, processedAt, replaces),
			...(paidAt ? [this.paymentResetStatement(projection, paidAt)] : []),
			...(withdrawalUntil
				? [
						this.database
							.prepare(
								`UPDATE billing_subscriptions
								 SET withdrawal_until = MAX(COALESCE(withdrawal_until, ?1), ?1)
								 WHERE stripe_subscription_id = ?2`
							)
							.bind(withdrawalUntil, projection.stripeSubscriptionId)
					]
				: []),
			this.database
				.prepare(
					`UPDATE stripe_events SET state = 'processed', processed_at = ?1, safe_error_code = NULL,
						stripe_subscription_id = ?2, stripe_created_at = ?3, event_status = ?4
					 WHERE stripe_event_id = ?5 AND (
						?6 IN ('canceled', 'incomplete_expired', 'incomplete')
						OR EXISTS (SELECT 1 FROM billing_subscriptions WHERE stripe_subscription_id = ?2)
					 )`
				)
				.bind(
					processedAt,
					projection.stripeSubscriptionId,
					projection.eventCreatedAt,
					eventStatus,
					eventId,
					projection.status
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

	async claimedHouseholdPurges(now: string, limit = 10): Promise<string[]> {
		const size = boundedSize(limit);
		return (
			await this.database
				.prepare(
					`SELECT household_id FROM household_deletion_requests
					 WHERE ${PURGE_TAKEN_UP_SQL} AND recoverable_until <= ?
					 ORDER BY recoverable_until, household_id LIMIT ?`
				)
				.bind(now, size)
				.all<{ household_id: string }>()
		).results.map(({ household_id }) => household_id);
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
		if (!(await forgetSavedFrom(this.database, householdId))) {
			return { complete: false, rowsDeleted: 0 };
		}

		const rowsDeleted = await deleteInOrder(
			this.database,
			HOUSEHOLD_PURGE_STATEMENTS,
			householdId,
			size
		);
		if (rowsDeleted >= size) return { complete: false, rowsDeleted };

		await this.database.batch([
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
	pendingPayerCleanups(limit = 10): Promise<readonly AuditRow[]> {
		return this.unfinishedAudits(
			'billing_payer_cleanup_pending',
			'payer-cleanup:',
			'payer-cleanup-completed:',
			limit
		);
	}

	/** Remembers to delete a Stripe customer once its last period ends, at `dueAt`. */
	async planCustomerDeletion(input: {
		customerId: string;
		householdId: string;
		dueAt: string;
		now: string;
	}): Promise<void> {
		await this.audit({
			idempotencyKey: `${CUSTOMER_DELETION_PREFIX}${input.customerId}`,
			householdId: input.householdId,
			actorUserId: null,
			eventType: 'billing_customer_deletion_planned',
			occurredAt: input.now,
			safeDetails: { dueAt: input.dueAt }
		});
	}

	/** Takes the payer off the plan of a Stripe customer. */
	async clearPayer(customerId: string): Promise<void> {
		await this.database
			.prepare(
				'UPDATE billing_subscriptions SET subscriber_user_id = NULL WHERE stripe_customer_id = ?'
			)
			.bind(customerId)
			.run();
	}

	/** The Stripe customers whose last period is over. */
	async dueCustomerDeletions(now: string, limit = 10): Promise<readonly string[]> {
		const rows = await this.unfinishedAudits(
			'billing_customer_deletion_planned',
			CUSTOMER_DELETION_PREFIX,
			'customer-deleted:',
			limit,
			now
		);
		return rows.map(({ idempotencyKey }) => idempotencyKey.slice(CUSTOMER_DELETION_PREFIX.length));
	}

	/**
	 * Its ended plan stays in D1: the next checkout names its new customer after the old one, so a
	 * second checkout finds what the first one paid for, before the webhook is here.
	 */
	async finishCustomerDeletion(customerId: string, now: string): Promise<void> {
		await this.database.batch([
			this.database
				.prepare(
					`UPDATE billing_subscriptions SET status = 'canceled' WHERE stripe_customer_id = ?`
				)
				.bind(customerId),
			this.auditStatement({
				idempotencyKey: `customer-deleted:${customerId}`,
				householdId: null,
				actorUserId: null,
				eventType: 'billing_customer_deleted',
				occurredAt: now
			})
		]);
	}

	/**
	 * Rows of one type that no row with the same key under `donePrefix` finishes, oldest first. A row
	 * with a `dueAt` in its details waits until `now` reaches it.
	 */
	private async unfinishedAudits(
		eventType: string,
		pendingPrefix: string,
		donePrefix: string,
		limit: number,
		now = ''
	): Promise<readonly AuditRow[]> {
		return (
			(
				await this.database
					.prepare(
						`SELECT pending.idempotency_key AS idempotencyKey, pending.household_id AS householdId,
						pending.safe_details AS safeDetails, pending.occurred_at AS occurredAt
					 FROM billing_audit_events pending
					 WHERE pending.event_type = ?1
					 AND COALESCE(json_extract(pending.safe_details, '$.dueAt'), '') <= ?5
					 AND NOT EXISTS (
						SELECT 1 FROM billing_audit_events done
						WHERE done.idempotency_key = ?2 || substr(pending.idempotency_key, ?3)
					 )
					 ORDER BY pending.occurred_at, pending.idempotency_key LIMIT ?4`
					)
					// SQLite counts from 1, so the rest of the key starts one past the prefix.
					.bind(eventType, donePrefix, pendingPrefix.length + 1, boundedSize(limit), now)
					.all<AuditRow>()
			).results
		);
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

	/**
	 * The only way a plan gets into `billing_subscriptions`. In the same transaction it remembers the
	 * plan that was there and the one that is there after it, so `wasPlan` knows every plan a household
	 * ever had, also one from before this was recorded. It reads both from the row itself, so a
	 * subscription that didn't get the row is never remembered.
	 */
	private planStatements(
		projection: SubscriptionProjectionWrite,
		updatedAt: string,
		replaces?: ReplacedPlan
	): D1PreparedStatement[] {
		const remember = () =>
			this.database
				.prepare(
					`INSERT INTO billing_audit_events
					 (id, idempotency_key, household_id, event_type, safe_details, occurred_at)
					 SELECT ?1, '${PLAN_PREFIX}' || stripe_subscription_id, household_id, 'household_plan',
						'{}', ?2
					 FROM billing_subscriptions
					 -- Nobody had a plan from a first payment that was never made.
					 WHERE household_id = ?3 AND status NOT IN ('incomplete', 'incomplete_expired')
					 ON CONFLICT(idempotency_key) DO NOTHING`
				)
				.bind(crypto.randomUUID(), updatedAt, projection.householdId);
		return [
			remember(),
			this.subscriptionUpsertStatement(projection, updatedAt, replaces),
			remember()
		];
	}

	private subscriptionUpsertStatement(
		projection: SubscriptionProjectionWrite,
		updatedAt: string,
		replaces?: ReplacedPlan
	): D1PreparedStatement {
		return this.database
			.prepare(
				`INSERT INTO billing_subscriptions (
					household_id, stripe_customer_id, stripe_subscription_id, stripe_price_id,
					subscriber_user_id, status, current_period_end, cancel_at_period_end,
					scheduled_price_id, interruption_started_at, grace_until, last_successful_payment_at,
					last_stripe_event_created_at, last_stripe_event_id, updated_at
				) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
				ON CONFLICT(household_id) DO UPDATE SET
					stripe_customer_id = excluded.stripe_customer_id,
					stripe_subscription_id = excluded.stripe_subscription_id,
					stripe_price_id = excluded.stripe_price_id,
					-- Who paid for the plan before has nothing to do with a new one.
					subscriber_user_id = CASE
						WHEN billing_subscriptions.stripe_subscription_id = excluded.stripe_subscription_id
							THEN COALESCE(excluded.subscriber_user_id, billing_subscriptions.subscriber_user_id)
						ELSE excluded.subscriber_user_id END,
					status = excluded.status,
					current_period_end = excluded.current_period_end,
					cancel_at_period_end = excluded.cancel_at_period_end,
					scheduled_price_id = excluded.scheduled_price_id,
					-- Only a payment sets this one, and a new subscription starts without any.
					withdrawal_until = CASE
						WHEN billing_subscriptions.stripe_subscription_id = excluded.stripe_subscription_id
							THEN billing_subscriptions.withdrawal_until
						ELSE NULL END,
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
				-- One subscription per household: another one only takes the row when the current one has
				-- ended, or when the caller found out in Stripe that it doesn't count. That answer is only
				-- good while the row is as it was then: a first payment can be finished in between.
				WHERE (billing_subscriptions.stripe_subscription_id = excluded.stripe_subscription_id
					OR ((billing_subscriptions.status IN ('canceled', 'incomplete_expired')
							OR (billing_subscriptions.stripe_subscription_id = ?
								AND billing_subscriptions.status = ?))
						-- Slow news about a former plan can still say that it runs.
						AND NOT EXISTS (
							SELECT 1 FROM billing_audit_events
							WHERE idempotency_key = '${PLAN_PREFIX}' || excluded.stripe_subscription_id
						)))
				-- The times only put the events of one subscription in order. A plan that runs replaces one
				-- that ended, also when it was paid just before that end and Stripe says so later.
				AND (billing_subscriptions.last_stripe_event_created_at IS NULL
					OR (excluded.stripe_subscription_id <> billing_subscriptions.stripe_subscription_id
						AND excluded.status NOT IN ('canceled', 'incomplete_expired', 'incomplete'))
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
				projection.scheduledPriceId,
				projection.interruptionStartedAt,
				projection.graceUntil,
				projection.lastSuccessfulPaymentAt,
				projection.eventCreatedAt,
				projection.eventId,
				updatedAt,
				replaces?.subscriptionId ?? null,
				replaces?.status ?? null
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
