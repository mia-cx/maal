/** Dutch tax law asks for 7 years, counted from the end of the year a record was made in. */
const KEPT_YEARS = 7;
const BATCH_SIZE = 5_000;

const hasAccount = (column: string): string =>
	`EXISTS (SELECT 1 FROM users WHERE workos_user_id = ${column})`;

/** What says who paid, and who got money back. A tax audit or a dispute needs the person in these. */
const NAMES_PAYER = `event_type IN
	('withdrawal_submitted', 'billing_owner_transferred', 'double_payment_found')`;

/**
 * Records the limit on refunds reads, of a household where a refund still counts: for the household,
 * or for someone who paid there. See `refusesNewPlan`. They stay together, because a withdrawal
 * without its settlement would be paid back again.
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

const deleteInBatches = async (
	database: D1Database,
	table: 'billing_audit_events' | 'stripe_events',
	condition: string,
	cutoff: string
): Promise<number> => {
	const statement = database
		.prepare(
			`DELETE FROM ${table} WHERE rowid IN (
			  SELECT rowid FROM ${table} WHERE ${condition} LIMIT ${BATCH_SIZE})`
		)
		.bind(cutoff);
	let deleted = 0;
	for (;;) {
		const { changes } = (await statement.run()).meta;
		deleted += changes;
		if (changes < BATCH_SIZE) return deleted;
	}
};

/**
 * Takes people out of the billing records once their account is gone, and deletes the records when the
 * 7 years are over. It looks at what is left after the account and household purges, so run it behind
 * those. Every statement finds only what is left to do. Returns how many rows it changed or deleted.
 *
 * - Trial claims lose the person at once. The household keeps its own claim as long as it exists.
 * - Audit events lose the person at once, unless they say who paid. Those keep it for the 7 years.
 * - Household deletions keep who asked and what was paid back for the 7 years. The household's ID and
 *   that it was deleted stay, because a food preference can still name that household.
 * - Stripe events name nobody, and are deleted after the 7 years.
 */
export const cleanBillingRecords = async (database: D1Database, now: string): Promise<number> => {
	const cutoff = `${new Date(now).getUTCFullYear() - KEPT_YEARS}-01-01T00:00:00.000Z`;
	const results = await database.batch([
		// The column takes no NULL and no value twice, so the claim's own random ID fills it.
		database.prepare(
			`UPDATE billing_trial_claims SET workos_user_id = 'deleted:' || id
			 WHERE workos_user_id NOT LIKE 'deleted:%' AND NOT ${hasAccount('billing_trial_claims.workos_user_id')}`
		),
		// One that isn't started yet can still have something in Stripe to undo.
		database.prepare(
			`DELETE FROM billing_trial_claims WHERE workos_user_id LIKE 'deleted:%' AND state = 'started'
			 AND NOT EXISTS (SELECT 1 FROM households
			  WHERE household_id = billing_trial_claims.household_id)`
		),
		// The note to take a former payer's cards off the plan, and that it is done.
		database.prepare(
			`DELETE FROM billing_audit_events WHERE rowid IN (
			  SELECT cleanup.rowid FROM billing_audit_events cleanup JOIN billing_audit_events done
			   ON done.idempotency_key = 'payer-cleanup-completed'
			    || substr(cleanup.idempotency_key, instr(cleanup.idempotency_key, ':'))
			  WHERE cleanup.event_type IN
			   ('billing_payer_cleanup_pending', 'billing_payer_cleanup_completed'))`
		),
		database
			.prepare(
				`UPDATE billing_audit_events SET actor_user_id = NULL
				 WHERE actor_user_id IS NOT NULL AND (occurred_at < ? OR NOT ${NAMES_PAYER})
				 AND NOT ${hasAccount('billing_audit_events.actor_user_id')}`
			)
			.bind(cutoff),
		// A transfer also names who took over, in its details and at the end of its key.
		database
			.prepare(
				`UPDATE billing_audit_events SET safe_details = '{}',
				  idempotency_key = substr(idempotency_key, 1, length(idempotency_key)
				   - length(json_extract(safe_details, '$.newSubscriberUserId'))) || id
				 WHERE event_type = 'billing_owner_transferred' AND occurred_at < ?
				 AND json_extract(safe_details, '$.newSubscriberUserId') IS NOT NULL
				 AND NOT ${hasAccount(`json_extract(billing_audit_events.safe_details, '$.newSubscriberUserId')`)}`
			)
			.bind(cutoff),
		database
			.prepare(
				`UPDATE household_deletion_requests SET requester_user_id = '', stripe_cancellation_id = NULL,
				  stripe_charge_id = NULL, stripe_refund_id = NULL, previewed_amount_minor = NULL,
				  refunded_amount_minor = NULL, currency = NULL
				 WHERE state IN ('purged', 'recovered') AND requested_at < ? AND requester_user_id <> ''`
			)
			.bind(cutoff)
	]);
	return (
		results.reduce((total, { meta }) => total + meta.changes, 0) +
		(await deleteInBatches(
			database,
			'billing_audit_events',
			`occurred_at < ? AND NOT (${REFUND_COUNTS})`,
			cutoff
		)) +
		(await deleteInBatches(database, 'stripe_events', 'received_at < ?', cutoff))
	);
};
