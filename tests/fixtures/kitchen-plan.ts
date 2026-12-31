import { uuidv7 } from 'uuidv7';
import { vi } from 'vitest';

import type { MaalDatabase } from '$lib/client/local/database.js';
import type { BillingCapability, Refund } from '$lib/domain/billing/contracts.js';
import type { HouseholdPermission, Membership } from '$lib/domain/household/contracts.js';

const timestamp = '2026-08-21T12:00:00.000Z';
export const householdId = 'org_kitchen';

export const noPlan: BillingCapability = {
	householdId,
	state: 'disabled',
	stripeStatus: null,
	subscriberUserId: null,
	stripePriceId: null,
	currentPeriodEnd: null,
	interruptionStartedAt: null,
	graceUntil: null,
	validUntil: null,
	cancelAtPeriodEnd: false,
	stale: false,
	source: 'stripe-d1'
};
export const paidPlan: BillingCapability = {
	...noPlan,
	state: 'enabled',
	stripeStatus: 'active',
	subscriberUserId: 'user_alice',
	stripePriceId: 'price_month',
	currentPeriodEnd: '2099-09-21T12:00:00.000Z',
	validUntil: '2099-09-21T12:00:00.000Z'
};
export const trialing: BillingCapability = {
	...paidPlan,
	stripeStatus: 'trialing',
	subscriberUserId: 'user_bob',
	currentPeriodEnd: '2099-01-27T12:00:00.000Z'
};

const prices = (['week', 'month', 'year'] as const).map((interval, index) => ({
	id: `price_${interval}`,
	lookupKey: `maal_${interval}ly_v1`,
	amountMinor: [100, 300, 3000][index]!,
	currency: 'eur',
	interval,
	intervalCount: 1
}));

export const storedPrices = (trialAvailable: boolean) => ({
	key: `billing:${householdId}`,
	refreshedAt: timestamp,
	decodeVersion: 1,
	value: { prices, trialAvailable, trialUnavailableReason: null }
});

export const manager = ['households:write', 'meals:read', 'meals:write'] as const;
export const member = ['meals:read', 'meals:write'] as const;

const membership = (
	workosUserId: string,
	permissions: readonly HouseholdPermission[]
): Membership => ({
	membershipId: `membership_${workosUserId}`,
	householdId,
	workosUserId,
	roleSlug: permissions.includes('households:write') ? 'admin' : 'member',
	permissions: [...permissions],
	status: 'active',
	directoryManaged: false,
	workosCreatedAt: timestamp,
	lastVerifiedAt: timestamp,
	updatedAt: timestamp,
	source: 'workos',
	detachedAt: null,
	denialCode: null
});

/** Bob uses this device, in the Kitchen household. Alice manages it too. Returns his profile's ID. */
export const seedKitchen = async (
	database: MaalDatabase,
	{
		permissions = manager,
		capability = noPlan
	}: { permissions?: readonly HouseholdPermission[]; capability?: BillingCapability } = {}
): Promise<string> => {
	const profileId = uuidv7();
	await database.meta.put({ key: 'deviceId', value: uuidv7(), updatedAt: timestamp });
	await database.profiles.put({
		profileId,
		workosUserId: 'user_bob',
		displayName: 'Bob',
		email: 'bob@example.test',
		profilePictureUrl: null,
		locale: 'en-NL',
		timezone: 'Europe/Amsterdam',
		pinSalt: null,
		pinVerifier: null,
		lockPolicy: 'none',
		lastUsedAt: timestamp,
		authState: 'authenticated'
	});
	await database.authSlots.put({
		authSlotId: 'b'.repeat(32),
		profileId,
		workosUserId: 'user_bob',
		sessionState: 'authenticated',
		lastRefreshedAt: null,
		lastVerifiedAt: null,
		nextRetryAt: null,
		retryCount: 0
	});
	await database.households.put({
		householdId,
		name: 'Kitchen',
		locale: 'en-NL',
		timezone: 'Europe/Amsterdam',
		weekStartsOn: 1,
		defaultPlannedYield: 4,
		preferredDinnerTime: '18:30',
		stalenessThresholdMinutes: 180,
		createdByUserId: 'user_alice',
		deletionState: 'active',
		localOnly: false,
		schemaVersion: 1,
		revision: 1,
		createdAt: timestamp,
		updatedAt: timestamp,
		deletedAt: null,
		conflictClocks: {}
	});
	await database.memberships.bulkPut([
		membership('user_bob', permissions),
		membership('user_alice', manager)
	]);
	await database.userAttributions.put({
		workosUserId: 'user_alice',
		displayName: 'Alice',
		profilePictureUrl: null
	});
	await database.billingCapabilities.put(capability);
	await database.uiState.bulkPut([
		{ key: 'activeProfileId', value: profileId },
		{ key: `activeHouseholdId:${profileId}`, value: householdId }
	]);
	return profileId;
};

export type Answer = () => Response | Promise<Response>;

export const status =
	(
		capability: BillingCapability,
		trialAvailable: boolean,
		newPlanRefused?: true,
		paidBack?: Refund
	) =>
	() =>
		Response.json({
			schemaVersion: 1,
			capability,
			prices,
			trialAvailable,
			trialUnavailableReason: null,
			newPlanRefused,
			paidBack,
			refreshedAt: timestamp
		});

/**
 * Answers `/billing/<action>`, and the household's members with `household`. Everything else fails.
 * Returns the billing actions asked for.
 */
export const stubBilling = (answers: Record<string, Answer>) => {
	const asked: string[] = [];
	vi.stubGlobal(
		'fetch',
		vi.fn<typeof fetch>(async (input) => {
			const action = /\/billing\/([a-z-]+)/.exec(String(input))?.[1];
			if (action) asked.push(action);
			const household = String(input).endsWith(`/households/${householdId}`) && 'household';
			return (
				(await answers[action ?? (household || '')]?.()) ??
				Response.json({ error: { _tag: 'Unavailable' } }, { status: 503 })
			);
		})
	);
	return asked;
};
