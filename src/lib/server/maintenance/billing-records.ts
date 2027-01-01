import { BATCH_SIZE, runInBatches } from './batches.js';

/** Dutch tax law asks for 7 years, counted from the end of the year a record was made in. */
const KEPT_YEARS = 7;

const hasAccount = (column: string): string =>
	`EXISTS (SELECT 1 FROM users WHERE workos_user_id = ${column})`;

/** What says who paid, and who got money back. A tax audit or a dispute needs the person in these. */
const NAMES_PAYER = `event_type IN
	('withdrawal_submitted', 'billing_owner_transferred', 'double_payment_found')`;

/**
 * Records the limit on refunds reads, of a household where a refund still counts: for the household,
 * or for someone who paid there. See `refusesNewPlan`.
 */
const REFUND_COUNTS = `event_type IN ('withdrawal_submitted', 'withdrawal_settled',
	 'withdrawal_refunded_late', 'billing_owner_transferred')
	AND household_id IN (
	 SELECT refunded.household_id FROM billing_audit_events refunded
	 WHERE refunded.event_type = 'withdrawal_submitted' AND (
	  EXISTS (SELECT 1 FROM households WHERE household_id = refunded.household_id)
	  OR EXISTS (SELECT 1 FROM billing_audit_events payer
	   WHERE payer.household_id = refunded.household_id
	   AND payer.event_type IN ('withdrawal_submitted', 'billing_owner_transferred')
	   AND ${hasAccount('payer.actor_user_id')})))`;

/** The key of the row that says a payer cleanup is done, or of the one that asks for it. */
const cleanupKey = (prefix: string, key: string): string =>
	`'${prefix}' || substr(${key}, instr(${key}, ':'))`;

/** The household's deletion can't be tried again or recovered any more. */
const DELETION_IS_OVER = `state IN ('purged', 'recovered')`;

/**
 * What changes nightly, in order. `?1` is the first moment whose records are not over yet. Each
 * statement finds only what is left to do, and takes a limited number of rows, oldest first. So a
 * request to pay something back always goes before the row that says it was paid back. Without that
 * row, it would be paid back again.
 */
const STEPS: readonly {
	readonly name: string;
	readonly table: string;
	readonly change: 'DELETE' | `SET ${string}`;
	readonly where: string;
}[] = [
	{
		// The column takes no NULL and no value twice, so the claim's own random ID fills it.
		name: 'trial_claims_without_person',
		table: 'billing_trial_claims',
		change: `SET workos_user_id = 'deleted:' || id`,
		where: `workos_user_id NOT LIKE 'deleted:%'
			AND NOT ${hasAccount('billing_trial_claims.workos_user_id')}`
	},
	{
		// One that isn't started yet can still have something in Stripe to undo.
		name: 'trial_claims_of_nobody',
		table: 'billing_trial_claims',
		change: 'DELETE',
		where: `workos_user_id LIKE 'deleted:%' AND state = 'started' AND NOT EXISTS (
			SELECT 1 FROM households WHERE household_id = billing_trial_claims.household_id)`
	},
	{
		// The note to take a former payer's cards off the plan goes first, or it would be done again.
		name: 'finished_payer_cleanups',
		table: 'billing_audit_events',
		change: 'DELETE',
		where: `event_type = 'billing_payer_cleanup_pending' AND EXISTS (
			SELECT 1 FROM billing_audit_events done WHERE done.idempotency_key =
			 ${cleanupKey('payer-cleanup-completed', 'billing_audit_events.idempotency_key')})`
	},
	{
		name: 'payer_cleanup_answers',
		table: 'billing_audit_events',
		change: 'DELETE',
		where: `event_type = 'billing_payer_cleanup_completed' AND NOT EXISTS (
			SELECT 1 FROM billing_audit_events pending WHERE pending.idempotency_key =
			 ${cleanupKey('payer-cleanup', 'billing_audit_events.idempotency_key')})`
	},
	{
		name: 'audit_events_without_person',
		table: 'billing_audit_events',
		change: 'SET actor_user_id = NULL',
		where: `actor_user_id IS NOT NULL AND (occurred_at < ?1 OR NOT ${NAMES_PAYER})
			AND NOT ${hasAccount('billing_audit_events.actor_user_id')}`
	},
	{
		// A transfer also names who took over, in its details and at the end of its key.
		name: 'transfers_without_person',
		table: 'billing_audit_events',
		change: `SET safe_details = '{}', idempotency_key = substr(idempotency_key, 1,
			length(idempotency_key) - length(json_extract(safe_details, '$.newSubscriberUserId'))) || id`,
		where: `event_type = 'billing_owner_transferred' AND occurred_at < ?1
			AND json_extract(safe_details, '$.newSubscriberUserId') IS NOT NULL AND NOT
			${hasAccount(`json_extract(billing_audit_events.safe_details, '$.newSubscriberUserId')`)}`
	},
	{
		name: 'audit_events',
		table: 'billing_audit_events',
		change: 'DELETE',
		where: `occurred_at < ?1 AND NOT (${REFUND_COUNTS})`
	},
	{
		name: 'household_deletions_without_person',
		table: 'household_deletion_requests',
		change: `SET requester_user_id = ''`,
		where: `requested_at < ?1 AND requester_user_id <> ''`
	},
	{
		name: 'household_deletions_without_payment',
		table: 'household_deletion_requests',
		change: `SET stripe_cancellation_id = NULL, stripe_charge_id = NULL, stripe_refund_id = NULL,
			previewed_amount_minor = NULL, refunded_amount_minor = NULL, currency = NULL`,
		where: `requested_at < ?1 AND ${DELETION_IS_OVER} AND COALESCE(stripe_cancellation_id,
			stripe_charge_id, stripe_refund_id, previewed_amount_minor, refunded_amount_minor, currency)
			IS NOT NULL`
	},
	{
		name: 'stripe_events',
		table: 'stripe_events',
		change: 'DELETE',
		where: 'received_at < ?1'
	}
];

/**
 * Takes people out of the billing records once their account is gone, and deletes the records when the
 * 7 years are over. It looks at what is left after the account and household purges, so run it behind
 * those. Returns how many rows it changed or deleted.
 *
 * - Trial claims lose the person at once. The household keeps its own claim as long as it exists.
 * - Audit events lose the person at once, unless they say who paid. Those keep it for the 7 years.
 * - Household deletions keep who asked and what was paid back for the 7 years. The household's ID and
 *   that it was deleted stay, because a food preference can still name that household. One that never
 *   finished keeps what trying again needs.
 * - Stripe events name nobody, and are deleted after the 7 years.
 */
export const cleanBillingRecords = async (
	database: D1Database,
	now: string,
	batchSize = BATCH_SIZE
): Promise<number> => {
	const cutoff = `${new Date(now).getUTCFullYear() - KEPT_YEARS}-01-01T00:00:00.000Z`;
	let changed = 0;
	await runInBatches(
		STEPS.map(({ name, table, change, where }) => ({
			name,
			run: async () => {
				const statement =
					change === 'DELETE' ? `DELETE FROM ${table}` : `UPDATE ${table} ${change}`;
				const { meta } = await database
					.prepare(
						`${statement} WHERE rowid IN (
						  SELECT rowid FROM ${table} WHERE ?1 IS NOT NULL AND ${where} ORDER BY rowid LIMIT ?2)`
					)
					.bind(cutoff, batchSize)
					.run();
				changed += meta.changes;
				return meta.changes >= batchSize;
			}
		})),
		{ minutes: 1, batches: 500 }
	);
	return changed;
};
