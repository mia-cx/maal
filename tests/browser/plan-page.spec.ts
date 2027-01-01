import { afterEach, expect, test, vi } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';

import { refreshBillingOnLoad } from '$lib/client/billing.js';
import { clearBrowserDatabasePromises, getBrowserDatabase } from '$lib/client/local/browser.js';
import type { MaalDatabase } from '$lib/client/local/database.js';
import type { BillingCapability } from '$lib/domain/billing/contracts.js';
import PlanPage from '../../src/routes/(app)/subscribe/+page.svelte';
import {
	householdId,
	manager,
	member,
	noPlan,
	paidPlan,
	seedKitchen,
	status,
	storedPrices,
	stubBilling,
	trialing,
	type Answer
} from '../fixtures/kitchen-plan.js';
import '../../src/routes/layout.css';

const app = vi.hoisted(() => ({
	page: { url: new URL('https://maal.test/subscribe'), state: {} },
	goto: vi.fn(async () => {})
}));
vi.mock('$app/state', () => ({ page: app.page }));
vi.mock('$app/navigation', () => ({ goto: app.goto }));

afterEach(async () => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
	app.goto.mockClear();
	await (await getBrowserDatabase()).delete();
	clearBrowserDatabasePromises();
});

/** Stripe still retries this one, so the Worker refuses a second checkout. */
const lapsedPlan = (subscriberUserId: string): BillingCapability => ({
	...noPlan,
	stripeStatus: 'past_due',
	subscriberUserId
});
const refused = (reason: string) => () =>
	Response.json({ error: { _tag: 'BillingConflictError', reason } }, { status: 409 });

/** Opens the plan page for Bob. */
const open = async (
	who: Parameters<typeof seedKitchen>[1] = {},
	{
		query = '',
		seed = async () => {}
	}: { query?: string; seed?: (database: MaalDatabase) => Promise<unknown> } = {}
) => {
	const database = await getBrowserDatabase();
	await seedKitchen(database, who);
	await seed(database);
	app.page.url = new URL(`https://maal.test/subscribe${query}`);
	return render(PlanPage);
};
const withPrices = (trialAvailable: boolean) => ({
	seed: (database: MaalDatabase) => database.remoteProjectionMeta.put(storedPrices(trialAvailable))
});

test.each([
	{ trialAvailable: true, action: 'Start trial', endpoint: 'trial' },
	{ trialAvailable: false, action: 'Start subscription', endpoint: 'checkout' }
])(
	'opening the page brings the prices, and all three say $action',
	async ({ trialAvailable, action, endpoint }) => {
		const asked = stubBilling({ status: status(noPlan, trialAvailable) });
		const screen = await open();

		await expect.element(screen.getByRole('heading', { name: 'Kitchen' })).toBeVisible();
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
	'at %i wide, nothing moves when prices arrive or fail, or a trial does not start',
	async (width) => {
		await page.viewport(width, 900);
		const { promise: answer, resolve: answerNow } = Promise.withResolvers<Response>();
		const answers: Record<string, Answer> = { status: () => answer };
		stubBilling(answers);
		const screen = await open();
		await expect.element(screen.getByText(/^Connect your own AI agent/)).toBeVisible();
		const section = screen.container.querySelector('section section')!;
		const height = section.getBoundingClientRect().height;
		const week = () => screen.getByText('per week').last().element().getBoundingClientRect().top;
		const place = week();
		const expectSamePlaces = () => {
			expect(section.getBoundingClientRect().height).toBeCloseTo(height, 0);
			expect(week()).toBeCloseTo(place, 0);
		};

		answerNow(Response.json({}, { status: 503 }));
		await expect.element(screen.getByText('The plans didn’t load.').first()).toBeVisible();
		expectSamePlaces();

		answers.status = status(noPlan, true);
		await screen.getByRole('button', { name: 'Try again' }).click();
		const start = screen.getByRole('button', { name: 'Start trial' });
		await expect.poll(() => start.elements().length).toBe(3);
		await expect.element(screen.getByText('30 days free, no card needed.').last()).toBeVisible();
		expectSamePlaces();

		await start.first().click();
		await expect.element(screen.getByText(/Couldn’t start the trial/).last()).toBeVisible();
		expectSamePlaces();
	}
);

test.each([
	{ query: '?from=mcp', address: '/plan?settings=mcp' },
	{ query: '?from=invites', address: '/household#invites' },
	{ query: '?from=recipe', address: '/menu' },
	{ query: '', address: '/household#sync' },
	{ query: '?from=https://evil.test', address: '/household#sync' },
	{ query: '?from=constructor', address: '/household#sync' }
])('a trial started at "$query" goes on at $address', async ({ query, address }) => {
	const answers: Record<string, Answer> = {
		status: status(noPlan, true),
		trial: () => Response.json({ started: true })
	};
	stubBilling(answers);
	const screen = await open({}, { query });
	const start = screen.getByRole('button', { name: 'Start trial' }).first();
	await expect.element(start).toBeEnabled();

	answers.status = status(trialing, false);
	await start.click();

	await expect
		.poll(() => app.goto.mock.calls)
		.toEqual([
			[expect.stringMatching(new RegExp(`${RegExp.escape(address)}$`)), expect.anything()]
		]);
});

test('someone who paid waits for the plan without seeing prices, and then goes on', async () => {
	const answers: Record<string, Answer> = { status: status(noPlan, false) };
	stubBilling(answers);
	const screen = await open(
		{},
		{ query: '?from=mcp&billing=checkout-success', ...withPrices(false) }
	);
	await expect.element(screen.getByText('Opening…')).toBeVisible();
	expect(screen.getByRole('button', { name: 'Start subscription' }).elements()).toHaveLength(0);
	expect(app.goto).not.toHaveBeenCalled();

	// Stripe told the Worker, so the next time the app asks, the plan is there.
	answers.status = status(ownPlan, false);
	const database = await getBrowserDatabase();
	await refreshBillingOnLoad(database, app.page.url, fetch, async () => {});

	await expect
		.poll(() => app.goto.mock.calls)
		.toEqual([[expect.stringMatching(/\/plan\?settings=mcp$/), expect.anything()]]);
});

test.each([360, 1280])(
	'at %i wide, someone who paid for a plan the household already had stays, reads that it comes back, and nothing moves',
	async (width) => {
		await page.viewport(width, 900);
		const answers: Record<string, Answer> = { status: status(noPlan, false) };
		stubBilling(answers);
		const screen = await open({}, { query: '?billing=checkout-success', ...withPrices(false) });
		await expect.element(screen.getByText('Opening…')).toBeVisible();

		// Alice was first. The Worker hears about Bob’s own payment a moment later.
		answers.status = status(paidPlan, false);
		const height = () =>
			screen.container.querySelector('section section')!.getBoundingClientRect().height;
		let before = 0;
		await refreshBillingOnLoad(await getBrowserDatabase(), app.page.url, fetch, async () => {
			await expect.element(screen.getByText('Active', { exact: true })).toBeVisible();
			before = height();
			answers.status = status(paidPlan, false, undefined, { amountMinor: 3_000, currency: 'eur' });
		});

		await expect
			.element(
				screen.getByText(
					'This household already has a subscription. €30 is on its way back to you.'
				)
			)
			.toBeVisible();
		expect(height()).toBe(before);
		expect(app.goto).not.toHaveBeenCalled();
	}
);

test('without a household, it goes to onboarding, which starts the trial', async () => {
	stubBilling({});
	await open(
		{},
		{
			seed: (database) =>
				Promise.all([
					database.households.clear(),
					database.memberships.clear(),
					database.uiState.where('key').startsWith('activeHouseholdId').delete()
				])
		}
	);
	await expect
		.poll(() => app.goto.mock.calls)
		.toEqual([[expect.stringMatching(/\/onboarding$/), expect.anything()]]);
});

test('a trial started from stored prices stays, when the answer from before it comes last', async () => {
	const { promise: opening, resolve: answerLate } = Promise.withResolvers<Response>();
	const answers: Record<string, Answer> = {
		status: () => opening,
		trial: () => Response.json({ started: true })
	};
	const asked = stubBilling(answers);
	const screen = await open({}, withPrices(true));
	const start = screen.getByRole('button', { name: 'Start trial' }).first();
	await expect.element(start).toBeEnabled();
	await expect.poll(() => asked).toEqual(['status']);

	answers.status = status(trialing, false);
	await start.click();
	const trial = screen.getByText(/^Trial until/);
	await expect.element(trial).toBeVisible();
	answerLate(status(noPlan, true)());
	await new Promise((resolve) => setTimeout(resolve, 200));

	await expect.element(trial).toBeVisible();
	const database = await getBrowserDatabase();
	expect((await database.billingCapabilities.get(householdId))?.state).toBe('enabled');
});

test('offers the trial when the Worker refuses paid checkout because one is possible', async () => {
	const answers: Record<string, Answer> = { checkout: refused('trial_available') };
	stubBilling(answers);
	const screen = await open({}, withPrices(false));
	const subscribe = screen.getByRole('button', { name: 'Start subscription' }).first();
	await expect.element(subscribe).toBeEnabled();

	answers.status = status(noPlan, true);
	await subscribe.click();

	await expect.element(screen.getByRole('button', { name: 'Start trial' }).first()).toBeEnabled();
});

test.each([360, 1280])(
	'at %i wide, after two refunds the prices stay, no plan starts, and it says whom to email',
	async (width) => {
		await page.viewport(width, 900);
		const answers: Record<string, Answer> = { status: status(noPlan, false) };
		stubBilling(answers);
		const screen = await open({}, withPrices(false));
		const start = screen.getByRole('button', { name: 'Start subscription' });
		await expect.element(start.first()).toBeEnabled();
		const places = () =>
			[...screen.container.querySelectorAll('section section :is(h2, li, button)')].map((element) =>
				Math.round(element.getBoundingClientRect().top)
			);
		const before = places();

		// The second refund came after this page opened, so the Worker says it first.
		answers.checkout = refused('refunded_twice');
		answers.status = status(noPlan, false, true);
		await start.first().click();

		await expect
			.element(screen.getByText('After two refunds, email support@maal.is to start a new plan.'))
			.toBeVisible();
		await expect
			.element(screen.getByRole('link', { name: 'support@maal.is' }))
			.toHaveAttribute('href', 'mailto:support@maal.is');
		await expect.element(screen.getByText('€30')).toBeVisible();
		for (const button of start.all()) await expect.element(button).toBeDisabled();
		expect(screen.getByRole('alert').elements()).toHaveLength(0);
		expect(places()).toEqual(before);
	}
);

test('a running plan can still be switched and cancelled after two refunds', async () => {
	stubBilling({ status: status(ownPlan, false, true) });
	const screen = await open({ capability: ownPlan }, withPrices(false));

	await expect
		.element(screen.getByRole('button', { name: 'Switch', exact: true }).first())
		.toBeEnabled();
	await expect.element(screen.getByRole('button', { name: 'Cancel plan' })).toBeEnabled();
	expect(screen.getByRole('link', { name: 'support@maal.is' }).elements()).toHaveLength(0);
});

test('sends a billing owner to the portal when Stripe still holds their subscription', async () => {
	const asked = stubBilling({ checkout: refused('already_subscribed') });
	const screen = await open({ capability: lapsedPlan('user_bob') }, withPrices(false));
	await expect.element(screen.getByRole('button', { name: 'Payment and invoices' })).toBeVisible();

	await screen.getByRole('button', { name: 'Start subscription' }).first().click();

	await expect.poll(() => asked).toEqual(['status', 'checkout', 'portal']);
});

test('tells a manager who does not own billing why checkout is refused', async () => {
	const answers: Record<string, Answer> = { checkout: refused('already_subscribed') };
	stubBilling(answers);
	const screen = await open({ capability: lapsedPlan('user_alice') }, withPrices(false));
	const start = screen.getByRole('button', { name: 'Start subscription' });
	await expect.element(start.first()).toBeEnabled();

	// Alice paid since this page opened.
	answers.status = status(paidPlan, false);
	await start.first().click();

	await expect.element(screen.getByRole('alert')).toHaveTextContent(/already has a subscription/);
	await expect.element(screen.getByText('Active', { exact: true })).toBeVisible();
	expect(start.elements()).toHaveLength(0);
});

test('a member who can’t manage sees who can start a plan, and no prices', async () => {
	stubBilling({ status: status(noPlan, true) });
	const screen = await open({ permissions: member }, withPrices(true));

	await expect.element(screen.getByText('No active plan')).toBeVisible();
	await expect
		.element(screen.getByText('Alice can start a plan for this household.'))
		.toBeVisible();
	expect(screen.getByRole('button', { name: /Start/ }).elements()).toHaveLength(0);
});

test('with a plan it shows how that stands, and lets its owner hand over the billing', async () => {
	stubBilling({ status: status(trialing, false) });
	const screen = await open({ permissions: manager, capability: trialing });

	await expect.element(screen.getByText('Trial until January 27, 2099')).toBeVisible();
	await expect.element(screen.getByRole('button', { name: 'Payment and invoices' })).toBeVisible();
	await screen.getByText('Choose a household manager').click();
	await expect.element(page.getByRole('option', { name: 'Alice' })).toBeVisible();
	expect(app.goto).not.toHaveBeenCalled();
});

/** Bob pays by the month, and can't withdraw any more. */
const ownPlan: BillingCapability = {
	...paidPlan,
	subscriberUserId: 'user_bob',
	withdrawalUntil: '2020-01-21T12:00:00.000Z'
};

test.each([360, 1280])(
	'at %i wide, who pays plans a switch, undoes it, and cancels and keeps the plan, and nothing moves',
	async (width) => {
		await page.viewport(width, 900);
		const answers: Record<string, Answer> = {
			status: status(ownPlan, false),
			plan: () => Response.json({ switched: true }),
			cancellation: () => Response.json({ cancelled: true })
		};
		const asked = stubBilling(answers);
		const screen = await open({ capability: ownPlan }, withPrices(false));
		const button = (name: string) => screen.getByRole('button', { name, exact: true });
		await expect.element(button('Current plan')).toBeDisabled();
		const places = () =>
			[...screen.container.querySelectorAll('section section :is(h2, li, button)')].map(
				(element) => {
					const { top, left, width: wide } = element.getBoundingClientRect();
					return [top, left, wide].map(Math.round);
				}
			);
		await expect.poll(() => asked).toEqual(['status']);
		const before = places();

		answers.status = status({ ...ownPlan, scheduledPriceId: 'price_year' }, false);
		await button('Switch').nth(1).click();
		await expect.element(screen.getByText('From September 21, 2099: €30 per year')).toBeVisible();
		await expect.element(button('Next plan')).toBeDisabled();
		expect(places()).toEqual(before);

		answers.status = status(ownPlan, false);
		await button('Keep plan').click();
		await expect
			.element(
				screen.getByText(
					'If you switch, the new price starts on September 21, 2099, when your paid period ends.'
				)
			)
			.toBeVisible();
		expect(places()).toEqual(before);

		answers.status = status({ ...ownPlan, cancelAtPeriodEnd: true }, false);
		await button('Cancel plan').click();
		await expect.element(screen.getByText('Ends on September 21, 2099')).toBeVisible();
		await expect.element(button('Switch').first()).toBeDisabled();
		expect(places()).toEqual(before);

		answers.status = status(ownPlan, false);
		await button('Keep plan').click();
		await expect.element(button('Cancel plan')).toBeVisible();
		expect(places()).toEqual(before);
		expect(asked.filter((action) => action !== 'status')).toEqual([
			'plan',
			'plan',
			'cancellation',
			'cancellation'
		]);
	}
);

test('within the period, who pays withdraws after confirming who they are, and hears what comes back', async () => {
	const open14Days = { ...ownPlan, withdrawalUntil: '2098-12-31T12:00:00.000Z' } as const;
	const answers: Record<string, Answer> = {
		status: status(open14Days, false),
		withdrawal: () =>
			Response.json({
				submittedAt: '2098-12-20T12:00:00.000Z',
				refund: { amountMinor: 600, currency: 'eur' }
			})
	};
	const asked = stubBilling(answers);
	const screen = await open({ capability: open14Days }, withPrices(false));
	await expect.element(screen.getByText('Possible until December 30, 2098')).toBeVisible();
	await screen.getByRole('button', { name: 'Withdraw from contract' }).click();
	const dialog = page.getByRole('dialog');
	await expect.element(dialog.getByText('Bob (bob@example.test)')).toBeVisible();
	expect(asked).not.toContain('withdrawal');

	answers.status = status({ ...noPlan, stripeStatus: 'canceled' }, false);
	await dialog.getByRole('button', { name: 'Confirm withdrawal' }).click();

	await expect
		.element(screen.getByText(/^You withdrew from the contract on December 20, 2098/))
		.toHaveTextContent('€6 is on its way back to you.');
	await expect.element(screen.getByRole('button', { name: 'Save confirmation' })).toBeVisible();
	expect(screen.getByRole('button', { name: 'Withdraw from contract' }).elements()).toHaveLength(0);
});

test('someone who doesn’t pay for the plan can’t switch, cancel or withdraw', async () => {
	stubBilling({ status: status(paidPlan, false) });
	const screen = await open({ capability: paidPlan }, withPrices(false));

	await expect.element(screen.getByText('Active', { exact: true })).toBeVisible();
	expect(screen.getByRole('button').elements()).toHaveLength(1);
});

test('on a new device it fetches who can take over the billing, and nothing moves', async () => {
	const { promise: members, resolve: membersNow } = Promise.withResolvers<Response>();
	const askForMembers = vi.fn(async () => (await members).clone());
	stubBilling({ status: status(trialing, false), household: askForMembers });
	const database = await getBrowserDatabase();
	const user = (workosUserId: string, displayName: string) => ({
		workosUserId,
		displayName,
		email: 'someone@example.test',
		profilePictureUrl: null
	});
	let answer: object = {};
	const screen = await open(
		{ capability: trialing },
		{
			seed: async () => {
				const [alice, bob, household] = await Promise.all([
					database.memberships.get('membership_user_alice'),
					database.memberships.get('membership_user_bob'),
					database.households.get(householdId)
				]);
				answer = {
					household,
					membership: bob,
					members: [
						{ membership: bob, user: user('user_bob', 'Bob') },
						{ membership: alice, user: user('user_alice', 'Alice') }
					],
					invites: []
				};
				// Signing in only brings someone's own membership.
				await database.memberships.delete('membership_user_alice');
				await database.userAttributions.clear();
			}
		}
	);
	const manage = screen.getByRole('button', { name: 'Payment and invoices' });
	await expect.element(manage).toBeVisible();
	const height = () =>
		screen.container.querySelector('section section')!.getBoundingClientRect().height;
	const before = height();
	const choose = screen.getByText('Choose a household manager');
	await expect.element(choose).not.toBeVisible();

	membersNow(Response.json({ schemaVersion: 1, payload: answer }));

	await expect.element(choose).toBeVisible();
	expect(height()).toBe(before);
	await choose.click();
	await expect.element(page.getByRole('option', { name: 'Alice' })).toBeVisible();
	// Storing the answer must not ask for the next one.
	expect(askForMembers).toHaveBeenCalledOnce();
});

test('without a connection it shows the stored prices, and asks again when it is back', async () => {
	const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
	const asked = stubBilling({ status: status(paidPlan, false) });
	const screen = await open({}, withPrices(true));
	await expect.element(screen.getByText('€30')).toBeVisible();
	await expect.element(screen.getByRole('button', { name: 'Start trial' }).first()).toBeDisabled();
	expect(asked).toEqual([]);

	online.mockReturnValue(true);
	window.dispatchEvent(new Event('online'));

	await expect.element(screen.getByText('Active', { exact: true })).toBeVisible();
});

test.each([360, 1280])(
	'at %i wide, before a plan starts it says how plans renew, with the terms and the right to withdraw',
	async (width) => {
		await page.viewport(width, 900);
		const { promise: answer, resolve: answerNow } = Promise.withResolvers<Response>();
		stubBilling({ status: () => answer });
		const screen = await open();
		const terms = screen.getByRole('link', { name: 'terms of use' });
		await expect.element(terms).toHaveAttribute('href', expect.stringMatching(/legal\/terms$/));
		const line = terms.element().parentElement!;
		expect(line.textContent).toBe(
			'Paid plans renew until you cancel in Maal. The terms of use apply, including your right to withdraw.'
		);
		const { top } = line.getBoundingClientRect();

		answerNow(status(noPlan, false)());
		await expect
			.element(screen.getByRole('button', { name: 'Start subscription' }).first())
			.toBeEnabled();
		expect(line.getBoundingClientRect().top).toBeCloseTo(top, 0);
	}
);

test.each([
	{ stripePriceId: 'price_month', price: '€3', sold: 'on sale' },
	{ stripePriceId: 'price_before', price: '€2.50', sold: 'no longer sold' }
])(
	'in a trial at a price that is $sold, who adds a payment method reads what they pay, and from when',
	async ({ stripePriceId, price }) => {
		const capability = { ...trialing, stripePriceId };
		const runningPrice = { amountMinor: 250, currency: 'eur', interval: 'month', intervalCount: 1 };
		stubBilling({
			status: async () =>
				Response.json({
					...((await status(capability, false)().json()) as object),
					...(stripePriceId === 'price_before' ? { runningPrice } : {})
				})
		});
		const screen = await open({ capability }, withPrices(false));

		await expect
			.element(
				screen.getByText(
					`With a payment method under “Payment and invoices”, you pay ${price} per month from January 27, 2099. Without one, the plan ends then.`
				)
			)
			.toBeVisible();
	}
);

test('who pays can withdraw without managing the household', async () => {
	const stillOpen = { ...ownPlan, withdrawalUntil: '2098-12-31T12:00:00.000Z' } as const;
	stubBilling({ status: status(stillOpen, false) });
	const screen = await open({ permissions: member, capability: stillOpen }, withPrices(false));

	await expect
		.element(screen.getByRole('button', { name: 'Withdraw from contract' }))
		.toBeEnabled();
});

test('who took over the billing gets their own invoices in Maal, and the payment page after that', async () => {
	stubBilling({
		status: status(ownPlan, false),
		portal: () =>
			Response.json({
				url: 'https://billing.test/session',
				invoices: [
					{
						url: 'https://invoice.test/bob',
						createdAt: '2098-08-21T12:00:00.000Z',
						amountMinor: 300,
						currency: 'eur'
					}
				]
			})
	});
	const screen = await open({ capability: ownPlan }, withPrices(false));
	await screen.getByRole('button', { name: 'Payment and invoices' }).click();

	const dialog = page.getByRole('dialog', { name: 'Payment and invoices' });
	await expect
		.element(dialog.getByRole('link', { name: 'August 21, 2098 €3' }))
		.toHaveAttribute('href', 'https://invoice.test/bob');
	await expect.element(dialog.getByRole('button', { name: 'Payment details' })).toBeEnabled();
});
