import { NotFoundException, WorkOS } from '@workos-inc/node';
import type Stripe from 'stripe';

import {
	purgeDeletedAccounts,
	type AccountPurgeIdentity
} from '$lib/server/account-deletion/index.js';
import {
	BillingRepository,
	createStripeClient,
	MAX_PURGE_ROWS,
	purgeExpiredHouseholds,
	reconcileOutstandingHouseholdDeletionRefunds,
	reconcilePendingPayerCleanups,
	reconcileStaleTrialClaims
} from '$lib/server/billing/index.js';
import { purgeEndedMcpSignIns } from '$lib/server/mcp/oauth/tokens.js';
import { endAllLeftoverLinks } from '$lib/server/sync/household-d1-repository.js';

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
	readonly accountsPurged: number;
	readonly accountsPending: number;
	readonly accountsFailed: number;
	readonly leftoverLinkHouseholdsEnded: number;
	readonly leftoverLinkHouseholdsFailed: number;
	readonly householdsPurged: number;
	readonly householdsPending: number;
	readonly householdRowsDeleted: number;
	readonly trialReservationsReleased: number;
	readonly trialRollbacksCompleted: number;
	readonly trialRollbacksPending: number;
	readonly deletionRefundsReconciled: number;
	readonly deletionRefundsPending: number;
	readonly payerCleanupsCompleted: number;
	readonly payerCleanupsPending: number;
}

interface MaintenanceIdentity extends AccountPurgeIdentity {
	deleteOrganization(householdId: string): Promise<void>;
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
	stripe: Stripe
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
	// Accounts go first, because they hand the households they leave empty to the household purge.
	const accountResult = await purgeDeletedAccounts({
		database,
		stripe,
		identity: workos,
		now: serverNow
	});
	const leftoverLinks = await endAllLeftoverLinks(database, serverNow);
	const householdResult = await purgeExpiredHouseholds({
		repository: new BillingRepository(database),
		stripe,
		now: serverNow,
		deleteWorkOSOrganization: workos.deleteOrganization,
		rowBatchSize: MAX_PURGE_ROWS
	});
	const trialResult = await reconcileStaleTrialClaims({
		repository: new BillingRepository(database),
		stripe,
		now: serverNow
	});
	const deletionRefundResult = await reconcileOutstandingHouseholdDeletionRefunds({
		repository: new BillingRepository(database),
		stripe,
		now: serverNow
	});
	const payerCleanupResult = await reconcilePendingPayerCleanups({
		repository: new BillingRepository(database),
		stripe,
		now: serverNow
	});
	return {
		...syncResult,
		accountsPurged: accountResult.purged,
		accountsPending: accountResult.pending,
		accountsFailed: accountResult.failed,
		leftoverLinkHouseholdsEnded: leftoverLinks.ended,
		leftoverLinkHouseholdsFailed: leftoverLinks.failed,
		householdsPurged: householdResult.purged.length,
		householdsPending: householdResult.pending.length,
		householdRowsDeleted: householdResult.rowsDeleted,
		trialReservationsReleased: trialResult.reservationsReleased,
		trialRollbacksCompleted: trialResult.rollbacksCompleted,
		trialRollbacksPending: trialResult.pending,
		deletionRefundsReconciled: deletionRefundResult.reconciled,
		deletionRefundsPending: deletionRefundResult.pending,
		payerCleanupsCompleted: payerCleanupResult.completed,
		payerCleanupsPending: payerCleanupResult.pending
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
			createStripeClient(env)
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
