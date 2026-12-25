import Dexie from 'dexie';
import { uuidv7 } from 'uuidv7';
import { afterEach, expect, test, vi } from 'vitest';
import { render } from 'vitest-browser-svelte';

import { openMaalDatabase, type MaalDatabase } from '$lib/client/local/database.js';
import BillingSettingsSection from '$lib/components/settings/billing-settings-section.svelte';
import type { BillingCapability } from '$lib/domain/billing/contracts.js';
import type { HouseholdPermission } from '$lib/domain/household/contracts.js';
import '../../src/routes/layout.css';

const timestamp = '2026-08-21T12:00:00.000Z';
const databases: MaalDatabase[] = [];

afterEach(async () => {
	vi.unstubAllGlobals();
	for (const database of databases) database.close();
	await Promise.all(databases.map((database) => Dexie.delete(database.name)));
	databases.length = 0;
});

const paidCapability: BillingCapability = {
	householdId: 'org_kitchen',
	state: 'enabled',
	stripeStatus: 'active',
	subscriberUserId: 'user_alice',
	stripePriceId: 'price_monthly',
	currentPeriodEnd: '2026-09-21T12:00:00.000Z',
	interruptionStartedAt: null,
	graceUntil: null,
	validUntil: '2026-09-21T12:00:00.000Z',
	cancelAtPeriodEnd: false,
	stale: false,
	source: 'stripe-d1'
};

/** Renders the section for Bob, signed in with the given household permissions. */
const renderForBob = async (
	permissions: readonly HouseholdPermission[],
	capability: BillingCapability | null,
	seed: (database: MaalDatabase) => Promise<unknown> = async () => {}
) => {
	const database = await openMaalDatabase(`billing-settings-${crypto.randomUUID()}`);
	databases.push(database);
	const profileId = uuidv7();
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
	await database.memberships.put({
		membershipId: 'membership_bob',
		householdId: 'org_kitchen',
		workosUserId: 'user_bob',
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
	if (capability) await database.billingCapabilities.put(capability);
	await seed(database);
	return render(BillingSettingsSection, {
		database,
		profileId,
		householdId: 'org_kitchen',
		householdName: 'Kitchen',
		workosUserId: 'user_bob',
		localOnly: false,
		transferCandidates: []
	});
};

test('offers the billing portal to a billing owner whose plan lapsed', async () => {
	const screen = await renderForBob(['households:write', 'meals:read'], {
		...paidCapability,
		state: 'disabled',
		stripeStatus: 'canceled',
		subscriberUserId: 'user_bob',
		validUntil: null
	});

	await expect.element(screen.getByText('No active plan')).toBeVisible();
	await expect.element(screen.getByRole('button', { name: /Manage subscription/ })).toBeVisible();
});

const monthlyPrice = {
	id: 'price_monthly',
	lookupKey: 'maal_monthly_v1',
	amountMinor: 500,
	currency: 'eur',
	interval: 'month',
	intervalCount: 1
} as const;

test.each([
	{ trialConfigured: false, action: 'Start subscription', endpoint: 'checkout' },
	{ trialConfigured: true, action: 'Start trial', endpoint: 'trial' }
])(
	'offers $action on a monthly price with trial configured: $trialConfigured',
	async ({ trialConfigured, action, endpoint }) => {
		const capability: BillingCapability = {
			...paidCapability,
			state: 'disabled',
			stripeStatus: null,
			subscriberUserId: null,
			validUntil: null
		};
		const fetcher = vi.fn<typeof fetch>(async (input) =>
			String(input).includes('/billing/status')
				? Response.json({
						schemaVersion: 1,
						capability,
						prices: [{ ...monthlyPrice, trialConfigured }],
						trialAvailable: true,
						trialUnavailableReason: null,
						refreshedAt: timestamp
					})
				: Response.json({ error: { _tag: 'BillingUnavailable' } }, { status: 503 })
		);
		vi.stubGlobal('fetch', fetcher);
		const screen = await renderForBob(['households:write', 'meals:read'], capability);
		await screen.getByRole('button', { name: 'See plans' }).click();
		await screen.getByRole('button', { name: action }).click();
		await expect
			.poll(() => String(fetcher.mock.calls.at(-1)?.[0]))
			.toContain(`/billing/${endpoint}`);
	}
);

test.each([
	{ cached: 'says there is no trial', price: { ...monthlyPrice, trialConfigured: false } },
	{ cached: 'predates trial settings', price: monthlyPrice }
])(
	'offers the trial instead of paid checkout when the cached price $cached',
	async ({ price: cachedPrice }) => {
		const capability: BillingCapability = {
			...paidCapability,
			state: 'disabled',
			stripeStatus: null,
			subscriberUserId: null,
			validUntil: null
		};
		const fetcher = vi.fn<typeof fetch>(async (input) =>
			String(input).endsWith('/billing/checkout')
				? Response.json(
						{ error: { _tag: 'BillingConflictError', reason: 'trial_available' } },
						{ status: 409 }
					)
				: Response.json({
						schemaVersion: 1,
						capability,
						prices: [{ ...monthlyPrice, trialConfigured: true }],
						trialAvailable: true,
						trialUnavailableReason: null,
						refreshedAt: timestamp
					})
		);
		vi.stubGlobal('fetch', fetcher);
		const screen = await renderForBob(['households:write', 'meals:read'], capability, (database) =>
			database.remoteProjectionMeta.put({
				key: 'billing:org_kitchen',
				refreshedAt: timestamp,
				decodeVersion: 1,
				value: { prices: [cachedPrice], trialAvailable: true, trialUnavailableReason: null }
			})
		);

		await screen.getByRole('button', { name: 'Start subscription' }).click();

		await expect.element(screen.getByRole('button', { name: 'Start trial' })).toBeEnabled();
	}
);

/** Stripe still retries the old subscription, so the Worker refuses a second checkout. */
const stubOpenSubscription = () => {
	const fetcher = vi.fn<typeof fetch>(async (input) =>
		String(input).endsWith('/billing/checkout')
			? Response.json(
					{ error: { _tag: 'BillingConflictError', reason: 'already_subscribed' } },
					{ status: 409 }
				)
			: Response.json({ error: { _tag: 'BillingUnavailable' } }, { status: 503 })
	);
	vi.stubGlobal('fetch', fetcher);
	return fetcher;
};

const lapsedCapability = (subscriberUserId: string): BillingCapability => ({
	...paidCapability,
	state: 'disabled',
	stripeStatus: 'past_due',
	subscriberUserId,
	validUntil: null
});

const cachePrices = (database: MaalDatabase) =>
	database.remoteProjectionMeta.put({
		key: 'billing:org_kitchen',
		refreshedAt: timestamp,
		decodeVersion: 1,
		value: { prices: [monthlyPrice], trialAvailable: false, trialUnavailableReason: null }
	});

test('lets a canceled billing owner load plans without cached pricing', async () => {
	const capability: BillingCapability = {
		...paidCapability,
		state: 'disabled',
		stripeStatus: 'canceled',
		subscriberUserId: 'user_bob',
		validUntil: null
	};
	const fetcher = vi.fn<typeof fetch>(async () =>
		Response.json({
			schemaVersion: 1,
			capability,
			prices: [monthlyPrice],
			trialAvailable: false,
			trialUnavailableReason: 'user_already_claimed',
			refreshedAt: timestamp
		})
	);
	vi.stubGlobal('fetch', fetcher);
	const screen = await renderForBob(['households:write', 'meals:read'], capability);

	await expect.element(screen.getByText('No active plan')).toBeVisible();
	await expect.element(screen.getByRole('button', { name: /Manage subscription/ })).toBeVisible();
	await screen.getByRole('button', { name: 'See plans' }).click();

	await expect.element(screen.getByRole('button', { name: 'Start subscription' })).toBeVisible();
	expect(fetcher).toHaveBeenCalledOnce();
});

test('sends a billing owner to the portal when Stripe still holds their subscription', async () => {
	const fetcher = stubOpenSubscription();
	const screen = await renderForBob(
		['households:write', 'meals:read'],
		lapsedCapability('user_bob'),
		cachePrices
	);

	await screen.getByRole('button', { name: 'Start subscription' }).click();

	await expect
		.poll(() => fetcher.mock.calls.map(([input]) => String(input).split('/billing/')[1]))
		.toEqual(['checkout', 'portal']);
});

test('tells a manager who does not own billing why checkout is refused', async () => {
	stubOpenSubscription();
	const screen = await renderForBob(
		['households:write', 'meals:read'],
		lapsedCapability('user_alice'),
		cachePrices
	);

	await screen.getByRole('button', { name: 'Start subscription' }).click();

	await expect.element(screen.getByText(/already has a subscription/)).toBeVisible();
});

test('lets a member refresh plan status without offering checkout', async () => {
	const fetcher = vi.fn<typeof fetch>(async () =>
		Response.json({
			schemaVersion: 1,
			capability: paidCapability,
			prices: [
				{
					id: 'price_monthly',
					lookupKey: 'maal_monthly_v1',
					amountMinor: 500,
					currency: 'eur',
					interval: 'month',
					intervalCount: 1
				}
			],
			trialAvailable: false,
			trialUnavailableReason: 'already_subscribed',
			refreshedAt: timestamp
		})
	);
	vi.stubGlobal('fetch', fetcher);
	const screen = await renderForBob(['meals:read', 'meals:write'], null);

	await expect.element(screen.getByText('No active plan')).toBeVisible();
	await expect.element(screen.getByRole('button', { name: 'See plans' })).not.toBeInTheDocument();
	await screen.getByRole('button', { name: 'Refresh' }).click();

	await expect.element(screen.getByText('Active', { exact: true })).toBeVisible();
	expect(fetcher).toHaveBeenCalledOnce();
	expect(String(fetcher.mock.calls[0]?.[0])).toContain('/billing/status?householdId=org_kitchen');
});

test.each([
	{ grant: 'household', plans: 0 },
	{ grant: 'personal', plans: 1 }
] as const)(
	'a $grant grant shows as active, keeps the portal, and offers plans only when others have none',
	async ({ grant, plans }) => {
		const screen = await renderForBob(
			['households:write', 'meals:read'],
			lapsedCapability('user_bob'),
			(database) =>
				Promise.all([
					cachePrices(database),
					database.authSlots.toCollection().modify({ planGrants: { org_kitchen: grant } })
				])
		);

		await expect.element(screen.getByText('Active', { exact: true })).toBeVisible();
		await expect.element(screen.getByRole('button', { name: /Manage subscription/ })).toBeVisible();
		expect(screen.getByRole('button', { name: 'Start subscription' }).elements()).toHaveLength(
			plans
		);
	}
);
