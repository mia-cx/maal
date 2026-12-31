import { NotFoundException, WorkOS } from '@workos-inc/node';
import type Stripe from 'stripe';

import {
	purgeDeletedAccounts,
	type AccountPurgeIdentity
} from '$lib/server/account-deletion/index.js';
import {
	BillingRepository,
	createStripeClient,
	deleteDepartedCustomers,
	MAX_PURGE_ROWS,
	purgeExpiredHouseholds,
	reconcilePendingPayerCleanups,
	reconcileStaleTrialClaims,
	settlePendingDoublePayments,
	settlePendingWithdrawals,
	stripeProductId
} from '$lib/server/billing/index.js';
import { purgeEndedMcpSignIns } from '$lib/server/mcp/oauth/tokens.js';
import { deleteUnusedPictures } from '$lib/server/pictures/store.js';
import { createReferralIdentity, type ReferralIdentity } from '$lib/server/referrals/identity.js';
import { settleEndedReferrals } from '$lib/server/referrals/invitations.js';

import { runScheduledSyncRetention } from './sync-retention.js';

type MaintenanceEnvironment = Env & {
	readonly WORKOS_API_KEY?: string;
	readonly WORKOS_CLIENT_ID?: string;
};

export interface ScheduledMaintenanceResult {
	readonly syncChangesDeleted: number;
	readonly syncReceiptsDeleted: number;
	readonly syncTombstonesDeleted: number;
	readonly syncScopesAdvanced: number;
	readonly referralsSettled: number;
	readonly referralsFailed: number;
	readonly accountsPurged: number;
	readonly accountsPending: number;
	readonly accountsFailed: number;
	readonly departedCustomersDeleted: number;
	readonly departedCustomersPending: number;
	readonly householdsPurged: number;
	readonly householdsPending: number;
	readonly householdRowsDeleted: number;
	readonly trialReservationsReleased: number;
	readonly trialRollbacksCompleted: number;
	readonly trialRollbacksPending: number;
	readonly withdrawalsSettled: number;
	readonly withdrawalsPending: number;
	readonly doublePaymentsSettled: number;
	readonly doublePaymentsPending: number;
	readonly payerCleanupsCompleted: number;
	readonly payerCleanupsPending: number;
	readonly picturesDeleted: number;
}

interface MaintenanceIdentity extends AccountPurgeIdentity {
	deleteOrganization(householdId: string): Promise<void>;
	readonly referrals: ReferralIdentity;
}

/** Treats a WorkOS resource that is already gone as `missing`, so a retried purge still finishes. */
const unlessMissing = async <A>(call: Promise<A>, missing: A): Promise<A> => {
	try {
		return await call;
	} catch (cause) {
		if (cause instanceof NotFoundException) return missing;
		throw cause;
	}
};

const maintenanceIdentity = (workos: WorkOS): MaintenanceIdentity => ({
	referrals: createReferralIdentity(workos),
	deleteOrganization: (householdId) =>
		unlessMissing(workos.organizations.deleteOrganization(householdId), undefined),
	deleteUser: (workosUserId) =>
		unlessMissing(workos.userManagement.deleteUser(workosUserId), undefined),
	listMemberIds: (householdId) =>
		unlessMissing(
			workos.userManagement
				.listOrganizationMemberships({ organizationId: householdId, statuses: ['active'] })
				.then((page) => page.autoPagination())
				.then((memberships) => memberships.map(({ userId }) => userId)),
			[]
		)
});

export const runScheduledMaintenance = async (
	database: D1Database,
	workos: MaintenanceIdentity,
	stripe: Stripe,
	bucket: R2Bucket,
	productId?: string
): Promise<ScheduledMaintenanceResult> => {
	const retention = await runScheduledSyncRetention(database);
	const syncResult = retention.reduce(
		(result, batch) => ({
			syncChangesDeleted: result.syncChangesDeleted + batch.changesDeleted,
			syncReceiptsDeleted: result.syncReceiptsDeleted + batch.receiptsDeleted,
			syncTombstonesDeleted: result.syncTombstonesDeleted + batch.tombstonesDeleted,
			syncScopesAdvanced: result.syncScopesAdvanced + batch.scopesAdvanced
		}),
		{
			syncChangesDeleted: 0,
			syncReceiptsDeleted: 0,
			syncTombstonesDeleted: 0,
			syncScopesAdvanced: 0
		}
	);
	const serverNow = retention[0]?.serverNow;
	if (!serverNow) throw new TypeError('Scheduled retention did not return D1 server time.');
	await purgeEndedMcpSignIns(database, serverNow);
	// Before the accounts, or someone whose account goes tonight could still be counted as new.
	const referralResult = await settleEndedReferrals({
		database,
		identity: workos.referrals,
		now: serverNow
	});
	// Before the accounts, whose purge deletes the Stripe customer that a refund is looked up by.
	const withdrawalResult = await settlePendingWithdrawals({
		repository: new BillingRepository(database),
		stripe,
		now: serverNow
	});
	const doublePaymentResult = await settlePendingDoublePayments({
		repository: new BillingRepository(database),
		stripe,
		now: serverNow
	});
	// Before the households, because an account hands those it leaves empty to the household purge.
	const accountResult = await purgeDeletedAccounts({
		database,
		stripe,
		identity: workos,
		now: serverNow
	});
	const departedResult = await deleteDepartedCustomers({
		repository: new BillingRepository(database),
		stripe,
		now: serverNow
	});
	const householdResult = await purgeExpiredHouseholds({
		repository: new BillingRepository(database),
		stripe,
		productId,
		now: serverNow,
		deleteWorkOSOrganization: workos.deleteOrganization,
		rowBatchSize: MAX_PURGE_ROWS
	});
	const trialResult = await reconcileStaleTrialClaims({
		repository: new BillingRepository(database),
		stripe,
		now: serverNow
	});
	const payerCleanupResult = await reconcilePendingPayerCleanups({
		repository: new BillingRepository(database),
		stripe,
		now: serverNow
	});
	// Last, because the account and household purges decide which pictures nothing uses any more.
	const picturesDeleted = await deleteUnusedPictures({ database, bucket }, serverNow);
	return {
		...syncResult,
		referralsSettled: referralResult.settled,
		referralsFailed: referralResult.failed,
		accountsPurged: accountResult.purged,
		accountsPending: accountResult.pending,
		accountsFailed: accountResult.failed,
		departedCustomersDeleted: departedResult.deleted,
		departedCustomersPending: departedResult.pending,
		householdsPurged: householdResult.purged.length,
		householdsPending: householdResult.pending.length,
		householdRowsDeleted: householdResult.rowsDeleted,
		trialReservationsReleased: trialResult.reservationsReleased,
		trialRollbacksCompleted: trialResult.rollbacksCompleted,
		trialRollbacksPending: trialResult.pending,
		withdrawalsSettled: withdrawalResult.settled,
		withdrawalsPending: withdrawalResult.pending,
		doublePaymentsSettled: doublePaymentResult.settled,
		doublePaymentsPending: doublePaymentResult.pending,
		payerCleanupsCompleted: payerCleanupResult.completed,
		payerCleanupsPending: payerCleanupResult.pending,
		picturesDeleted
	};
};

export const handleScheduledMaintenance = async (env: MaintenanceEnvironment): Promise<void> => {
	const startedAt = Date.now();
	try {
		if (!env.WORKOS_API_KEY) throw new TypeError('WorkOS API key unavailable.');
		const workos = new WorkOS(env.WORKOS_API_KEY, {
			...(env.WORKOS_CLIENT_ID ? { clientId: env.WORKOS_CLIENT_ID } : {})
		});
		const result = await runScheduledMaintenance(
			env.DB,
			maintenanceIdentity(workos),
			createStripeClient(env),
			env.UGC,
			stripeProductId(env)
		);
		console.log(
			JSON.stringify({
				event: 'maintenance_completed',
				durationMs: Date.now() - startedAt,
				...result
			})
		);
	} catch (cause) {
		console.error(
			JSON.stringify({
				event: 'maintenance_failed',
				durationMs: Date.now() - startedAt,
				error: cause instanceof Error ? cause.name : 'UnknownError'
			})
		);
		throw cause;
	}
};
