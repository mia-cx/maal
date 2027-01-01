import { Schema } from 'effect';

import type { MaalDatabase } from '$lib/client/local/database.js';
import { activeHouseholdKey } from '$lib/client/local/profiles.js';
import { setPlanGrant } from '$lib/client/plan-grants.js';
import { claimPlanTurn, takePlanTurn } from '$lib/client/plan-turns.js';
import { billingCapabilityWasPreviouslyPaid } from '$lib/domain/billing/capability.js';
import {
	BillingPortalPageSchema,
	BillingProjectionEnvelopeSchema,
	PlansOutOfReachSchema,
	WithdrawalReceiptSchema,
	type BillingCapability,
	type BillingPortalPage,
	type BillingProjectionEnvelope,
	type PlansOutOfReach,
	type WithdrawalReceipt
} from '$lib/domain/billing/contracts.js';
import type { PlanPlace } from '$lib/domain/billing/plan-places.js';
import { getLocale } from '$lib/paraglide/runtime.js';

type Fetch = typeof globalThis.fetch;

const slotForProfile = async (database: MaalDatabase, profileId: string): Promise<string> => {
	const slot = await database.authSlots.where('profileId').equals(profileId).first();
	if (!slot || slot.sessionState === 'revoked') throw new LocalBillingAuthRequired();
	return slot.authSlotId;
};

const route = (slotId: string, action: string): string =>
	`/api/auth-slots/${encodeURIComponent(slotId)}/billing/${action}`;

const errorTag = async (response: Response): Promise<string> => {
	const body = await response.json().catch(() => null);
	return typeof body === 'object' && body !== null && 'error' in body
		? JSON.stringify(body.error)
		: `HTTP ${response.status}`;
};

const post = async <T>(
	database: MaalDatabase,
	profileId: string,
	action: string,
	body: Readonly<Record<string, unknown>>,
	method: 'POST' | 'PATCH' = 'POST',
	fetcher: Fetch = globalThis.fetch
): Promise<T> => {
	const slotId = await slotForProfile(database, profileId);
	const response = await fetcher(route(slotId, action), {
		method,
		headers: { 'content-type': 'application/json', 'accept-language': getLocale() },
		body: JSON.stringify(body)
	});
	if (!response.ok) throw new LocalBillingRequestFailed(await errorTag(response));
	return (await response.json()) as T;
};

/**
 * Stores the household's plan, and the grant of the person whose slot asked for it. Returns the plan
 * this device has then: an answer that a later `turn` overtook changes nothing, except that its prices
 * are kept when there are none yet.
 */
export const applyBillingProjection = async (
	database: MaalDatabase,
	envelope: BillingProjectionEnvelope,
	authSlotId: string,
	turn = takePlanTurn()
): Promise<BillingCapability> => {
	const decoded = Schema.decodeUnknownSync(BillingProjectionEnvelopeSchema)(envelope);
	const { householdId } = decoded.capability;
	const key = `billing:${householdId}`;
	return database.transaction(
		'rw',
		[database.billingCapabilities, database.remoteProjectionMeta, database.authSlots],
		async () => {
			const overtaken = !claimPlanTurn(database, householdId, turn);
			if (!overtaken) {
				await database.billingCapabilities.put(decoded.capability);
				await setPlanGrant(
					database.authSlots.where('authSlotId').equals(authSlotId),
					householdId,
					decoded.planGrant
				);
			}
			if (!overtaken || !(await database.remoteProjectionMeta.get(key))) {
				await database.remoteProjectionMeta.put({
					key,
					refreshedAt: decoded.refreshedAt,
					decodeVersion: decoded.schemaVersion,
					value: {
						prices: decoded.prices,
						runningPrice: decoded.runningPrice ?? null,
						trialAvailable: decoded.trialAvailable,
						trialUnavailableReason: decoded.trialUnavailableReason,
						newPlanRefused: decoded.newPlanRefused ?? false,
						paidBack: decoded.paidBack ?? null
					}
				});
			}
			return (await database.billingCapabilities.get(householdId)) ?? decoded.capability;
		}
	);
};

/** Asks the Worker for the household's plan. The `capability` it returns is the one stored now. */
export const refreshBillingProjection = async (
	database: MaalDatabase,
	profileId: string,
	householdId: string,
	fetcher: Fetch = globalThis.fetch
): Promise<BillingProjectionEnvelope> => {
	const turn = takePlanTurn();
	const slotId = await slotForProfile(database, profileId);
	const response = await fetcher(
		`${route(slotId, 'status')}?householdId=${encodeURIComponent(householdId)}`
	);
	if (!response.ok) throw new LocalBillingRequestFailed(await errorTag(response));
	const decoded = Schema.decodeUnknownSync(BillingProjectionEnvelopeSchema)(await response.json());
	return { ...decoded, capability: await applyBillingProjection(database, decoded, slotId, turn) };
};

/**
 * Stores the plan of a household this profile just created or joined, so a member of a paid
 * household syncs without signing in again. The household change already succeeded; a failed read
 * leaves the plan to the next explicit refresh.
 */
export const refreshJoinedHouseholdBilling = async (
	database: MaalDatabase,
	profileId: string,
	{ householdId }: { readonly householdId: string },
	fetcher: Fetch = globalThis.fetch
): Promise<void> => {
	await refreshBillingProjection(database, profileId, householdId, fetcher).catch(() => undefined);
};

/** True for paid (enabled or grace) and stale households. Free and lapsed ones never poll. */
export const shouldRefreshBillingOnLaunch = async (
	database: MaalDatabase,
	householdId: string
): Promise<boolean> => {
	const capability = await database.billingCapabilities.get(householdId);
	if (!capability || !billingCapabilityWasPreviouslyPaid(capability)) return false;
	return capability.stale || capability.state !== 'disabled';
};

export const refreshBillingProjectionsOnLaunch = async (
	database: MaalDatabase,
	fetcher: Fetch = globalThis.fetch,
	excludedHouseholdId?: string
): Promise<{ attempted: number; refreshed: number }> => {
	const [capabilities, memberships, slots] = await Promise.all([
		database.billingCapabilities.toArray(),
		database.memberships
			.toArray()
			.then((records) => records.filter(({ status }) => status === 'active')),
		database.authSlots.where('sessionState').equals('authenticated').toArray()
	]);
	const profileByUserId = new Map(slots.map((slot) => [slot.workosUserId, slot.profileId]));
	const profileByHouseholdId = new Map<string, string>();
	for (const membership of memberships) {
		const profileId = profileByUserId.get(membership.workosUserId);
		if (profileId && !profileByHouseholdId.has(membership.householdId)) {
			profileByHouseholdId.set(membership.householdId, profileId);
		}
	}
	let attempted = 0;
	let refreshed = 0;
	for (const capability of capabilities) {
		if (capability.householdId === excludedHouseholdId) continue;
		const profileId = profileByHouseholdId.get(capability.householdId);
		if (!profileId || !(await shouldRefreshBillingOnLaunch(database, capability.householdId))) {
			continue;
		}
		attempted += 1;
		try {
			await refreshBillingProjection(database, profileId, capability.householdId, fetcher);
			refreshed += 1;
		} catch {
			// The cached plan stays in force. A later launch or explicit billing action retries.
		}
	}
	return { attempted, refreshed };
};

/** Waits between status reads while Stripe's Checkout webhook reaches the Worker (about 30 s). */
const CHECKOUT_WEBHOOK_RETRY_DELAYS_MS = [1_000, 2_000, 4_000, 8_000, 16_000] as const;

/** How long someone who just paid waits for their plan: every retry, and some time for the answers. */
export const CHECKOUT_WEBHOOK_WAIT_MS =
	CHECKOUT_WEBHOOK_RETRY_DELAYS_MS.reduce((total, pause) => total + pause, 0) + 5_000;

const delay = (milliseconds: number): Promise<void> =>
	new Promise((resolve) => setTimeout(resolve, milliseconds));

const activeHousehold = async (
	database: MaalDatabase
): Promise<{ profileId: string; householdId: string } | null> => {
	const profileId = (await database.uiState.get('activeProfileId'))?.value;
	if (typeof profileId !== 'string') return null;
	const householdId = (await database.uiState.get(activeHouseholdKey(profileId)))?.value;
	return typeof householdId === 'string' ? { profileId, householdId } : null;
};

/**
 * Runs once per page load. Paid and stale households get one status read. Stripe sends the payer
 * back with `?billing=checkout-success` or `?billing=returned` (portal): the active household is
 * then read too, and after Checkout re-read until the webhook's plan lands.
 */
export const refreshBillingOnLoad = async (
	database: MaalDatabase,
	url: URL,
	fetcher: Fetch = globalThis.fetch,
	wait: (milliseconds: number) => Promise<void> = delay
): Promise<void> => {
	const stripeReturn = url.searchParams.get('billing');
	const returned =
		stripeReturn === 'checkout-success' || stripeReturn === 'returned'
			? await activeHousehold(database)
			: null;
	// The return path owns this household's initial read and any webhook retries.
	await refreshBillingProjectionsOnLaunch(database, fetcher, returned?.householdId);
	if (!returned) return;

	const retries = stripeReturn === 'checkout-success' ? CHECKOUT_WEBHOOK_RETRY_DELAYS_MS : [];
	const payer = (await database.profiles.get(returned.profileId))?.workosUserId;
	for (const pause of [0, ...retries]) {
		if (pause > 0) await wait(pause);
		const projection = await refreshBillingProjection(
			database,
			returned.profileId,
			returned.householdId,
			fetcher
		).catch(() => null);
		if (!projection || projection.capability.state === 'disabled') continue;
		// Someone else's plan runs, so this payment goes back, once Stripe told the Worker about it.
		if (projection.paidBack || projection.capability.subscriberUserId === payer) return;
	}
};

/**
 * Opens paid Checkout, which comes back with the name of the place that needed the plan. When the
 * Worker says that a trial is possible instead, or that no new plan is, the cached plans were out of
 * date: they are read again, so the page shows how it is, and `url` is null.
 */
export const beginCheckout = async (
	database: MaalDatabase,
	profileId: string,
	householdId: string,
	priceId: string,
	from: PlanPlace,
	fetcher?: Fetch
): Promise<{ url: string | null }> => {
	try {
		return await post<{ url: string }>(
			database,
			profileId,
			'checkout',
			{ householdId, priceId, from, locale: getLocale(), idempotencyKey: crypto.randomUUID() },
			'POST',
			fetcher
		);
	} catch (cause) {
		const outOfDate =
			cause instanceof LocalBillingRequestFailed &&
			/trial_available|refunded_twice/.test(cause.safeMessage);
		if (!outOfDate) throw cause;
		await refreshBillingProjection(database, profileId, householdId, fetcher);
		return { url: null };
	}
};

export const beginTrial = (
	database: MaalDatabase,
	profileId: string,
	householdId: string,
	priceId: string | undefined,
	fetcher?: Fetch
): Promise<{ started: true }> =>
	post(
		database,
		profileId,
		'trial',
		{ householdId, ...(priceId ? { priceId } : {}) },
		'POST',
		fetcher
	);

/** Opens Stripe's page for payment methods. `invoices` are theirs, when that page can't show them. */
export const openBillingPortal = async (
	database: MaalDatabase,
	profileId: string,
	householdId: string,
	fetcher?: Fetch
): Promise<BillingPortalPage> =>
	Schema.decodeUnknownSync(BillingPortalPageSchema)(
		await post(database, profileId, 'portal', { householdId }, 'POST', fetcher)
	);

export const transferBillingOwner = (
	database: MaalDatabase,
	profileId: string,
	householdId: string,
	newSubscriberUserId: string,
	fetcher?: Fetch
): Promise<{ transferred: true }> =>
	post(database, profileId, 'transfer', { householdId, newSubscriberUserId }, 'POST', fetcher);

/** Chooses how often to pay. Choosing the plan that runs now undoes a planned switch. */
export const switchPlan = (
	database: MaalDatabase,
	profileId: string,
	householdId: string,
	priceId: string,
	fetcher?: Fetch
): Promise<{ switched: true }> =>
	post(database, profileId, 'plan', { householdId, priceId }, 'POST', fetcher);

/** Cancels the plan, or takes that back while it still runs. */
export const setPlanCancellation = (
	database: MaalDatabase,
	profileId: string,
	householdId: string,
	cancel: boolean,
	fetcher?: Fetch
): Promise<{ cancelled: boolean }> =>
	post(database, profileId, 'cancellation', { householdId, cancel }, 'POST', fetcher);

/** Withdraws from the contract within the legal period, which ends the plan and pays it back. */
export const withdrawFromPlan = async (
	database: MaalDatabase,
	profileId: string,
	householdId: string,
	fetcher?: Fetch
): Promise<WithdrawalReceipt> =>
	Schema.decodeUnknownSync(WithdrawalReceiptSchema)(
		await post(database, profileId, 'withdrawal', { householdId }, 'POST', fetcher)
	);

/** The plans this person can withdraw from without a plan page: see `PlansOutOfReachSchema`. */
export const readPlansOutOfReach = async (
	database: MaalDatabase,
	profileId: string,
	fetcher: Fetch = globalThis.fetch
): Promise<PlansOutOfReach['plans']> => {
	const response = await fetcher(route(await slotForProfile(database, profileId), 'withdrawal'));
	if (!response.ok) throw new LocalBillingRequestFailed(await errorTag(response));
	return Schema.decodeUnknownSync(PlansOutOfReachSchema)(await response.json()).plans;
};

/** Deletes the household and ends its plan. Returns what is paid back, if anything. */
export const requestHouseholdDeletion = async (
	database: MaalDatabase,
	profileId: string,
	householdId: string,
	fetcher?: Fetch
): Promise<WithdrawalReceipt['refund']> => {
	const deletion = await post<{
		state: string;
		refundedAmountMinor?: number | null;
		currency?: string | null;
	}>(database, profileId, 'household-deletion', { householdId }, 'POST', fetcher);
	await database.transaction(
		'rw',
		[database.households, database.billingCapabilities, database.authSlots],
		async () => {
			claimPlanTurn(database, householdId, takePlanTurn());
			await database.households.update(householdId, {
				deletionState: deletion.state === 'recoverable' ? 'recoverable' : 'deletionPending'
			});
			await setPlanGrant(database.authSlots.toCollection(), householdId, undefined);
			const capability = await database.billingCapabilities.get(householdId);
			if (capability) {
				await database.billingCapabilities.put({
					...capability,
					state: 'disabled',
					stripeStatus: capability.stripeStatus && 'canceled',
					validUntil: null,
					stale: false
				});
			}
		}
	);
	const { refundedAmountMinor: amountMinor, currency } = deletion;
	return amountMinor && currency ? { amountMinor, currency } : null;
};

export const recoverHousehold = async (
	database: MaalDatabase,
	profileId: string,
	householdId: string,
	fetcher?: Fetch
): Promise<void> => {
	await post(database, profileId, 'household-deletion', { householdId }, 'PATCH', fetcher);
	await database.households.update(householdId, { deletionState: 'active' });
};

export class LocalBillingAuthRequired extends Error {
	readonly _tag = 'LocalBillingAuthRequired';
	constructor() {
		super('Reauthenticate this profile to manage billing.');
	}
}

export class LocalBillingRequestFailed extends Error {
	readonly _tag = 'LocalBillingRequestFailed';
	constructor(readonly safeMessage: string) {
		super('The billing request failed.');
	}
}
