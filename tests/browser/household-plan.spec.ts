import Dexie from 'dexie';
import { uuidv7 } from 'uuidv7';
import { afterEach, expect, test, vi } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';

import { openMaalDatabase, type MaalDatabase } from '$lib/client/local/database.js';
import HouseholdSettings from '$lib/components/household/household-settings.svelte';
import type { BillingCapability } from '$lib/domain/billing/contracts.js';
import type { HouseholdPermission, Membership } from '$lib/domain/household/contracts.js';
import '../../src/routes/layout.css';

const timestamp = '2026-08-21T12:00:00.000Z';
const householdId = 'org_kitchen';
const databases: MaalDatabase[] = [];

afterEach(async () => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
	for (const database of databases) database.close();
	await Promise.all(databases.map((database) => Dexie.delete(database.name)));
	databases.length = 0;
});

const noPlan: BillingCapability = {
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
const paidPlan: BillingCapability = {
	...noPlan,
	state: 'enabled',
	stripeStatus: 'active',
	subscriberUserId: 'user_alice',
	stripePriceId: 'price_month',
	currentPeriodEnd: '2099-09-21T12:00:00.000Z',
	validUntil: '2099-09-21T12:00:00.000Z'
};
/** Stripe still retries this one, so the Worker refuses a second checkout. */
const lapsedPlan = (subscriberUserId: string): BillingCapability => ({
	...noPlan,
	stripeStatus: 'past_due',
	subscriberUserId
});

const prices = (['week', 'month', 'year'] as const).map((interval, index) => ({
	id: `price_${interval}`,
	lookupKey: `maal_${interval}ly_v1`,
	amountMinor: [100, 300, 3000][index]!,
	currency: 'eur',
	interval,
	intervalCount: 1
}));
const storedPrices = (trialAvailable: boolean) => ({
	key: `billing:${householdId}`,
	refreshedAt: timestamp,
	decodeVersion: 1,
	value: { prices, trialAvailable, trialUnavailableReason: null }
});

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

const manager = ['households:write', 'meals:read', 'meals:write'] as const;
const member = ['meals:read', 'meals:write'] as const;

/** Opens the household page for Bob. Alice manages the household too. */
const openForBob = async (
	permissions: readonly HouseholdPermission[],
	capability: BillingCapability,
	seed: (database: MaalDatabase) => Promise<unknown> = async () => {}
) => {
	const database = await openMaalDatabase(`household-plan-${crypto.randomUUID()}`);
	databases.push(database);
	const profileId = uuidv7();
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
	await seed(database);
	return render(HouseholdSettings, { database, profileId, householdId });
};

type Answer = () => Response | Promise<Response>;
const status = (capability: BillingCapability, trialAvailable: boolean) => () =>
	Response.json({
		schemaVersion: 1,
		capability,
		prices,
		trialAvailable,
		trialUnavailableReason: null,
		refreshedAt: timestamp
	});
const refused = (reason: string) => () =>
	Response.json({ error: { _tag: 'BillingConflictError', reason } }, { status: 409 });

/** Answers `/billing/<action>` and fails everything else. Returns the billing actions asked for. */
const stubBilling = (answers: Record<string, Answer>) => {
	const asked: string[] = [];
	vi.stubGlobal(
		'fetch',
		vi.fn<typeof fetch>(async (input) => {
			const action = /\/billing\/([a-z-]+)/.exec(String(input))?.[1];
			if (action) asked.push(action);
			return (
				(await answers[action ?? '']?.()) ??
				Response.json({ error: { _tag: 'Unavailable' } }, { status: 503 })
			);
		})
	);
	return asked;
};

test.each([
	{ trialAvailable: true, action: 'Start trial', endpoint: 'trial' },
	{ trialAvailable: false, action: 'Start subscription', endpoint: 'checkout' }
])(
	'opening the page brings the prices, and all three say $action',
	async ({ trialAvailable, action, endpoint }) => {
		const asked = stubBilling({ status: status(noPlan, trialAvailable) });
		const screen = await openForBob(manager, noPlan);

		const buttons = screen.getByRole('button', { name: action });
		await expect.poll(() => buttons.elements().length).toBe(3);
		// Storing the answer must not ask for the next one.
		await new Promise((resolve) => setTimeout(resolve, 200));
		expect(asked).toEqual(['status']);
		await buttons.nth(2).click();
		await expect.poll(() => asked).toContain(endpoint);
	}
);

test.each([360, 1280])(
	'at %i wide, nothing below moves when prices arrive, fail, or a trial starts',
	async (width) => {
		await page.viewport(width, 900);
		const trialing: BillingCapability = {
			...paidPlan,
			stripeStatus: 'trialing',
			subscriberUserId: 'user_bob',
			currentPeriodEnd: '2099-01-27T12:00:00.000Z'
		};
		const { promise: answer, resolve: answerNow } = Promise.withResolvers<Response>();
		const answers: Record<string, Answer> = { status: () => answer };
		stubBilling(answers);
		const screen = await openForBob(manager, noPlan);
		const below = screen.getByRole('heading', { name: 'Members' });
		await expect.element(below).toBeVisible();
		const place = below.element().getBoundingClientRect().top;
		const expectSamePlace = () =>
			expect(below.element().getBoundingClientRect().top).toBeCloseTo(place, 0);

		answerNow(Response.json({}, { status: 503 }));
		await expect.element(screen.getByText('The plans didn’t load.')).toBeVisible();
		expectSamePlace();

		answers.status = status(noPlan, true);
		await screen.getByRole('button', { name: 'Try again' }).click();
		const start = screen.getByRole('button', { name: 'Start trial' });
		await expect.poll(() => start.elements().length).toBe(3);
		await expect.element(screen.getByText('30 days free, no card needed.').last()).toBeVisible();
		expectSamePlace();

		await start.first().click();
		await expect.element(screen.getByText(/already used a trial/).last()).toBeVisible();
		expectSamePlace();

		answers.trial = () => Response.json({ started: true });
		answers.status = status(trialing, false);
		await start.first().click();
		await expect.element(screen.getByText('Trial until January 27, 2099')).toBeVisible();
		await expect
			.element(screen.getByText(/stops, unless you added a payment method/))
			.toBeVisible();
		await expect.element(screen.getByRole('button', { name: 'Invite people' })).toBeVisible();
		expectSamePlace();
	}
);

test('a trial started from stored prices stays, when the answer from before it comes last', async () => {
	const { promise: opening, resolve: answerLate } = Promise.withResolvers<Response>();
	const answers: Record<string, Answer> = {
		status: () => opening,
		trial: () => Response.json({ started: true })
	};
	const asked = stubBilling(answers);
	const screen = await openForBob(manager, noPlan, (database) =>
		database.remoteProjectionMeta.put(storedPrices(true))
	);
	const start = screen.getByRole('button', { name: 'Start trial' }).first();
	await expect.element(start).toBeEnabled();
	await expect.poll(() => asked).toEqual(['status']);

	answers.status = status({ ...paidPlan, stripeStatus: 'trialing' }, false);
	await start.click();
	const trial = screen.getByText(/^Trial until/);
	await expect.element(trial).toBeVisible();
	answerLate(status(noPlan, true)());
	await new Promise((resolve) => setTimeout(resolve, 200));

	await expect.element(trial).toBeVisible();
	expect((await databases.at(-1)!.billingCapabilities.get(householdId))?.state).toBe('enabled');
});

test('offers the trial when the Worker refuses paid checkout because one is possible', async () => {
	const answers: Record<string, Answer> = { checkout: refused('trial_available') };
	stubBilling(answers);
	const screen = await openForBob(manager, noPlan, (database) =>
		database.remoteProjectionMeta.put(storedPrices(false))
	);
	const subscribe = screen.getByRole('button', { name: 'Start subscription' }).first();
	await expect.element(subscribe).toBeEnabled();

	answers.status = status(noPlan, true);
	await subscribe.click();

	await expect.element(screen.getByRole('button', { name: 'Start trial' }).first()).toBeEnabled();
});

test('sends a billing owner to the portal when Stripe still holds their subscription', async () => {
	const asked = stubBilling({ checkout: refused('already_subscribed') });
	const screen = await openForBob(manager, lapsedPlan('user_bob'), (database) =>
		database.remoteProjectionMeta.put(storedPrices(false))
	);
	await expect.element(screen.getByRole('button', { name: /Manage subscription/ })).toBeVisible();

	await screen.getByRole('button', { name: 'Start subscription' }).first().click();

	await expect.poll(() => asked).toEqual(['status', 'checkout', 'portal']);
});

test('tells a manager who does not own billing why checkout is refused', async () => {
	stubBilling({ checkout: refused('already_subscribed') });
	const screen = await openForBob(manager, lapsedPlan('user_alice'), (database) =>
		database.remoteProjectionMeta.put(storedPrices(false))
	);

	await screen.getByRole('button', { name: 'Start subscription' }).first().click();

	await expect.element(screen.getByRole('alert')).toHaveTextContent(/already has a subscription/);
});

test('a member who can’t manage sees who can start a plan, and no button for it', async () => {
	stubBilling({ status: status(noPlan, true) });
	const screen = await openForBob(member, noPlan, (database) =>
		database.remoteProjectionMeta.put(storedPrices(true))
	);

	const plan = screen.getByRole('region', { name: 'Plan' });
	await expect.element(plan.getByText('No active plan')).toBeVisible();
	await expect.element(plan.getByText('Alice can start a plan for this household.')).toBeVisible();
	expect(plan.getByRole('button').elements()).toHaveLength(0);
	expect(screen.getByRole('link').elements()).toHaveLength(0);
});

test('without a connection it shows the stored prices, and asks again when it is back', async () => {
	const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
	const asked = stubBilling({ status: status(paidPlan, false) });
	const screen = await openForBob(manager, noPlan, (database) =>
		database.remoteProjectionMeta.put(storedPrices(true))
	);
	await expect.element(screen.getByText('€30')).toBeVisible();
	await expect.element(screen.getByRole('button', { name: 'Start trial' }).first()).toBeDisabled();
	expect(asked).toEqual([]);

	online.mockReturnValue(true);
	window.dispatchEvent(new Event('online'));

	await expect.element(screen.getByText('Active', { exact: true })).toBeVisible();
});

test.each([
	{ has: 'a paid plan', capability: paidPlan, grant: undefined, offered: false },
	{
		has: 'a grace period',
		capability: { ...paidPlan, state: 'grace', graceUntil: paidPlan.validUntil } as const,
		grant: undefined,
		offered: false
	},
	{ has: 'a household grant', capability: noPlan, grant: 'household', offered: false },
	// The other members still have none.
	{ has: 'a grant for Bob alone', capability: noPlan, grant: 'personal', offered: true }
] as const)('with $has, a plan is offered: $offered', async ({ capability, grant, offered }) => {
	stubBilling({});
	const screen = await openForBob(manager, capability, (database) =>
		Promise.all([
			database.remoteProjectionMeta.put(storedPrices(true)),
			grant && database.authSlots.toCollection().modify({ planGrants: { [householdId]: grant } })
		])
	);
	await expect.element(screen.getByRole('heading', { name: 'Members' })).toBeVisible();

	const count = offered ? 1 : 0;
	expect(screen.getByRole('button', { name: 'Start trial' }).elements()).toHaveLength(count * 3);
	// In place of the invite form, because someone who joins would see nothing.
	expect(screen.getByRole('link', { name: 'Start trial' }).elements()).toHaveLength(count);
	expect(screen.getByRole('button', { name: 'Invite people' }).elements()).toHaveLength(1 - count);
});
