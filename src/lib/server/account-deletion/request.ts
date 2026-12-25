import { Data } from 'effect';

import { HouseholdAdministrationRepository } from '$lib/server/household-administration/repository.js';
import { activeHouseholdIds } from '$lib/server/sync/catalog.js';
import { queryAll } from '$lib/server/sync/d1-snapshot.js';
import { billingOwnerMayLeave } from '$lib/server/billing/transfer.js';
import type { BillingSubscriptionRow } from '$lib/server/billing/repository.js';
import type { AccountDeletionBlockReason } from '$lib/domain/account-deletion.js';

import { pendingAccountDeletion, type PendingAccountDeletion } from './status.js';

const RECOVERY_MILLISECONDS = 30 * 24 * 60 * 60 * 1_000;

/** The person has to settle something in these households before their account can go. */
export class AccountDeletionBlocked extends Data.TaggedError('AccountDeletionBlocked')<{
	readonly reason: AccountDeletionBlockReason;
	readonly households: readonly string[];
}> {}

export class AccountRestoreUnavailable extends Data.TaggedError('AccountRestoreUnavailable')<
	Record<never, never>
> {}

const householdsTheyPayFor = async (
	database: D1Database,
	workosUserId: string
): Promise<string[]> =>
	(
		await queryAll<{
			name: string;
			status: BillingSubscriptionRow['status'];
			cancel_at_period_end: number;
		}>(
			database,
			`SELECT h.name, b.status, b.cancel_at_period_end FROM billing_subscriptions b
			 JOIN households h ON h.household_id = b.household_id
			 WHERE b.subscriber_user_id = ? ORDER BY h.name`,
			workosUserId
		)
	)
		.filter(
			({ status, cancel_at_period_end }) =>
				!billingOwnerMayLeave({ status, cancelAtPeriodEnd: cancel_at_period_end === 1 })
		)
		.map(({ name }) => name);

/**
 * Households whose other members would have no admin left. An admin whose account is being deleted
 * can't take over. A member whose account is being deleted still counts, because they can restore it.
 */
const householdsTheyAloneRun = async (
	database: D1Database,
	workosUserId: string
): Promise<string[]> => {
	const others = `SELECT 1 FROM household_memberships o WHERE o.household_id = mine.household_id
		AND o.status = 'active' AND o.workos_user_id <> mine.workos_user_id`;
	return (
		await queryAll<{ name: string }>(
			database,
			`SELECT h.name FROM household_memberships mine
			 JOIN households h ON h.household_id = mine.household_id
			 LEFT JOIN household_deletion_requests d ON d.household_id = mine.household_id
			 WHERE mine.workos_user_id = ? AND mine.status = 'active' AND mine.role_slug = 'admin'
			 AND (d.state IS NULL OR d.state = 'recovered')
			 AND EXISTS (${others} AND o.role_slug <> 'admin')
			 AND NOT EXISTS (${others} AND o.role_slug = 'admin' AND o.workos_user_id NOT IN (
			  SELECT workos_user_id FROM account_deletion_requests))
			 ORDER BY h.name`,
			workosUserId
		)
	).map(({ name }) => name);
};

/**
 * Runs `change` while no membership of the person's households can change, so two admins can't each
 * count on the other to stay. Someone else's change in progress fails it with `mutation_busy`.
 */
const withHouseholdsLocked = async <A>(
	database: D1Database,
	workosUserId: string,
	change: () => Promise<A>
): Promise<A> => {
	const households = new HouseholdAdministrationRepository(database);
	return (await activeHouseholdIds(database, workosUserId)).reduce(
		(run, householdId) => () => households.withMembershipMutationLock(householdId, run),
		change
	)();
};

/**
 * Starts the 30 days in which the account can be restored. Only this row changes, so a restore
 * brings back everything. Repeating the request keeps the first deadline.
 */
export const requestAccountDeletion = (
	database: D1Database,
	workosUserId: string,
	now: string
): Promise<PendingAccountDeletion> =>
	withHouseholdsLocked(database, workosUserId, () =>
		recordAccountDeletion(database, workosUserId, now)
	);

const recordAccountDeletion = async (
	database: D1Database,
	workosUserId: string,
	now: string
): Promise<PendingAccountDeletion> => {
	const paidFor = await householdsTheyPayFor(database, workosUserId);
	if (paidFor.length > 0) {
		throw new AccountDeletionBlocked({ reason: 'billing_owner_required', households: paidFor });
	}
	const runAlone = await householdsTheyAloneRun(database, workosUserId);
	if (runAlone.length > 0) {
		throw new AccountDeletionBlocked({ reason: 'last_admin', households: runAlone });
	}
	const recoverableUntil = new Date(Date.parse(now) + RECOVERY_MILLISECONDS).toISOString();
	await database
		.prepare(
			`INSERT INTO account_deletion_requests
			 (workos_user_id, state, requested_at, recoverable_until) VALUES (?, 'recoverable', ?, ?)
			 ON CONFLICT(workos_user_id) DO NOTHING`
		)
		.bind(workosUserId, now, recoverableUntil)
		.run();
	return (await pendingAccountDeletion(database, workosUserId)) ?? { recoverableUntil };
};

/** Cancels the deletion. It fails once the 30 days are over, when the purge may claim the row. */
export const restoreAccount = async (
	database: D1Database,
	workosUserId: string,
	now: string
): Promise<void> => {
	const restored = await database
		.prepare(
			`DELETE FROM account_deletion_requests
			 WHERE workos_user_id = ? AND state = 'recoverable' AND recoverable_until > ?`
		)
		.bind(workosUserId, now)
		.run();
	if (restored.meta.changes > 0) return;
	// A repeated restore finds no row, and the account is already back.
	if (await pendingAccountDeletion(database, workosUserId)) throw new AccountRestoreUnavailable();
};
