import { Miniflare } from 'miniflare';
import type Stripe from 'stripe';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';

import {
	BillingRepository,
	deleteHousehold,
	MAAL_PRICE_LOOKUP_KEYS,
	openWithdrawal,
	processStripeWebhook,
	setPlanCancellation,
	settlePendingWithdrawals,
	switchPlan,
	withdrawalDeadline,
	withdrawFromPlan,
	type PlanPayment
} from '$lib/server/billing/index.js';
import { D1_TEST_WORKER, applyD1Migrations, readD1MigrationFiles } from './d1-test-migrations.js';

const DAY = 86_400;
/** 2026-09-01T00:00:00Z, in seconds. */
const start = 1_788_220_800;
const iso = (seconds: number) => new Date(seconds * 1_000).toISOString();
const periodDays = { week: 7, month: 30, year: 365 } as const;
type Interval = keyof typeof periodDays;

const price = (interval: Interval) => ({
	id: `price_${interval}`,
	active: true,
	billing_scheme: 'per_unit',
	currency: 'eur',
	lookup_key: MAAL_PRICE_LOOKUP_KEYS[interval],
	product: 'prod_maal',
	recurring: { interval, interval_count: 1, usage_type: 'licensed' },
	type: 'recurring',
	unit_amount: { week: 100, month: 300, year: 3_000 }[interval]
});

interface Phase {
	start_date: number;
	end_date: number;
	items: { price: string }[];
	billing_cycle_anchor?: string;
	proration_behavior?: string;
}

let miniflare: Miniflare;
let repository: BillingRepository;
let households = 0;

beforeAll(async () => {
	miniflare = new Miniflare(D1_TEST_WORKER);
	const database = await miniflare.getD1Database('DB');
	await applyD1Migrations(database, await readD1MigrationFiles());
	await database
		.prepare("INSERT INTO users (workos_user_id) VALUES ('user_alice'), ('user_bob')")
		.run();
	repository = new BillingRepository(database);
});
afterAll(() => miniflare.dispose());
beforeEach(() => void vi.useFakeTimers({ toFake: ['Date'], now: start * 1_000 }));
afterEach(() => void vi.useRealTimers());

const setTime = (seconds: number) => vi.setSystemTime(seconds * 1_000);
/** Two changes are never in the same millisecond, because each one waits for Stripe. */
const passMoment = () => vi.setSystemTime(Date.now() + 1);
const nowSeconds = () => Math.floor(Date.now() / 1_000);

/** A household that Alice pays for, and the part of Stripe that its plan touches. */
const openHousehold = async (interval: Interval, status: 'trialing' | 'active') => {
	const suffix = (households += 1);
	const householdId = `org_${suffix}`;
	const id = `sub_${suffix}`;
	const customer = `cus_${suffix}`;
	const end = start + (status === 'trialing' ? 30 : periodDays[interval]) * DAY;
	const subscription = {
		id,
		object: 'subscription',
		status: status as Stripe.Subscription.Status,
		customer,
		metadata: { householdId, workosUserId: 'user_alice' },
		cancel_at_period_end: false,
		cancel_at: null as number | null,
		pause_collection: null,
		trial_end: status === 'trialing' ? end : null,
		discounts: [] as string[],
		schedule: null as null | { id: string; phases: Phase[]; current_phase: Phase },
		items: {
			data: [
				{ id: 'si', price: price(interval), current_period_start: start, current_period_end: end }
			]
		}
	};
	const item = subscription.items.data[0]!;
	const invoices: { id: string; price: string; paidAt: number; amount: number }[] = [];
	const refunded: string[] = [];
	const failing = new Set<string>();
	const step = async (name: string) => {
		await new Promise((resolve) => setImmediate(resolve));
		if (failing.has(name)) throw new Error(`Stripe ${name} failed`);
	};
	const stripe = {
		prices: { retrieve: async (priceId: string) => price(priceId.slice(6) as Interval) },
		subscriptions: {
			retrieve: async () => structuredClone(subscription),
			update: async (_: string, change: Stripe.SubscriptionUpdateParams) => {
				await step('update');
				if (change.items) {
					item.price = price(change.items[0]!.price!.slice(6) as Interval);
					// Without an explicit end, another interval starts a new period today.
					const trialEnd = change.trial_end as number | undefined;
					item.current_period_end = trialEnd ?? nowSeconds() + 30 * DAY;
					subscription.trial_end = trialEnd ?? null;
				}
				if (change.cancel_at_period_end !== undefined || change.cancel_at !== undefined) {
					if (subscription.schedule) throw new Error('managed by the subscription schedule');
					subscription.cancel_at_period_end = change.cancel_at_period_end ?? false;
					subscription.cancel_at = null;
				}
			},
			cancel: async () => {
				await step('cancel');
				if (subscription.status === 'canceled') throw new Error('No such subscription');
				subscription.status = 'canceled';
				return structuredClone(subscription);
			}
		},
		subscriptionSchedules: {
			create: async () => {
				const phase = {
					start_date: item.current_period_start,
					end_date: item.current_period_end,
					items: [{ price: item.price.id }]
				};
				subscription.schedule = { id: 'sched', phases: [phase], current_phase: phase };
				return structuredClone(subscription.schedule);
			},
			update: async (_: string, { phases }: { phases: Phase[] }) => {
				const [current, next] = phases;
				Object.assign(subscription.schedule!, {
					phases: [current, { ...next, start_date: current!.end_date }]
				});
			},
			release: async () => {
				if (!subscription.schedule) throw new Error('already released');
				subscription.schedule = null;
			}
		},
		invoices: {
			list: async () => ({
				data: invoices.map(({ id: invoiceId, price: priceId, paidAt, amount }) => ({
					id: invoiceId,
					created: paidAt,
					amount_paid: amount,
					currency: 'eur',
					status_transitions: { paid_at: paidAt },
					parent: { subscription_details: { subscription: id } },
					lines: { data: [{ pricing: { price_details: { price: priceId } } }] }
				}))
			})
		},
		invoicePayments: {
			list: async ({ invoice }: { invoice: string }) => ({
				data: [{ payment: { type: 'payment_intent', payment_intent: `pi_${invoice}` } }]
			})
		},
		refunds: {
			create: async (request: Stripe.RefundCreateParams) => {
				await step('refund');
				expect(request.amount).toBeUndefined();
				const intent = String(request.payment_intent);
				if (refunded.includes(intent)) {
					throw Object.assign(new Error('refunded'), { code: 'charge_already_refunded' });
				}
				refunded.push(intent);
			}
		}
	} as unknown as Stripe;

	/** Stripe tells Maal. With `seen`, Maal asked before a change and only stores the answer after it. */
	const deliver = (
		type: string,
		created = nowSeconds(),
		{ eventId = crypto.randomUUID() as string, seen = null as object | null } = {}
	) =>
		processStripeWebhook({
			stripe: seen
				? ({ ...stripe, subscriptions: { retrieve: async () => seen } } as unknown as Stripe)
				: stripe,
			repository,
			event: {
				id: eventId,
				type,
				created,
				data: {
					object: type.startsWith('invoice')
						? { object: 'invoice', parent: { subscription_details: { subscription: id } } }
						: { ...structuredClone(subscription), object: 'subscription' }
				}
			} as unknown as Stripe.Event,
			receivedAt: new Date().toISOString()
		});
	/** Someone pays for the running period, and Stripe tells Maal. */
	const pay = async () => {
		invoices.push({
			id: `in_${invoices.length + 1}`,
			price: item.price.id,
			paidAt: nowSeconds(),
			amount: item.price.unit_amount
		});
		await deliver('invoice.paid');
	};
	/** Goes to the end of the period, where Stripe starts the next one and a planned switch. */
	const renew = () => {
		const { schedule } = subscription;
		setTime(item.current_period_end);
		const next = schedule?.phases[1];
		if (schedule && next) {
			// Stripe's flexible billing keeps the old date without this, and then bills a part.
			expect(next.billing_cycle_anchor).toBe('phase_start');
			expect(next.proration_behavior).toBe('none');
			item.price = price(next.items[0]!.price.slice(6) as Interval);
			schedule.current_phase = { ...next, end_date: next.start_date + 7 * DAY };
		}
		subscription.trial_end = null;
		subscription.status = 'active';
		item.current_period_start = nowSeconds();
		item.current_period_end = nowSeconds() + periodDays[item.price.recurring.interval] * DAY;
	};
	const who = (workosUserId = 'user_alice') => ({ stripe, repository, householdId, workosUserId });

	await repository.database
		.prepare('INSERT INTO households (household_id) VALUES (?)')
		.bind(householdId)
		.run();
	await deliver('customer.subscription.created');
	return {
		stripe,
		householdId,
		subscription,
		item,
		refunded,
		failing,
		deliver,
		pay,
		renew,
		who,
		row: () => repository.subscription(householdId),
		switchTo: (to: Interval, by?: string) => {
			passMoment();
			return switchPlan({ ...who(by), productId: 'prod_maal', priceId: `price_${to}` });
		},
		cancel: (cancel: boolean, by?: string) => {
			passMoment();
			return setPlanCancellation({ ...who(by), cancel });
		},
		withdraw: (by?: string) => withdrawFromPlan({ ...who(by), now: new Date().toISOString() }),
		remove: (by = 'user_alice') =>
			deleteHousehold({
				stripe,
				repository,
				householdId,
				requesterUserId: by,
				now: new Date().toISOString()
			})
	};
};

describe('switching plans', () => {
	test('in a trial it counts at once, and the trial never gets longer', async () => {
		const plan = await openHousehold('month', 'trialing');
		const trialEnd = start + 30 * DAY;

		for (const [day, interval] of [
			[1, 'year'],
			[10, 'week'],
			[29, 'year']
		] as const) {
			setTime(start + day * DAY);
			await plan.switchTo(interval);
			expect(plan.subscription).toMatchObject({ status: 'trialing', trial_end: trialEnd });
			expect(await plan.row()).toMatchObject({
				stripePriceId: `price_${interval}`,
				scheduledPriceId: null,
				currentPeriodEnd: iso(trialEnd)
			});
		}
	});

	test('after the trial it starts when the paid period ends, also when Stripe says so late or twice', async () => {
		const plan = await openHousehold('month', 'active');
		await plan.pay();
		const beforeSwitch = structuredClone(plan.subscription);
		setTime(start + 10 * DAY);
		await plan.switchTo('year');
		const planned = {
			stripePriceId: 'price_month',
			scheduledPriceId: 'price_year',
			currentPeriodEnd: iso(start + 30 * DAY)
		};
		expect(await plan.row()).toMatchObject(planned);
		const stale = () =>
			plan.deliver('customer.subscription.updated', start + 9 * DAY, { seen: beforeSwitch });
		await stale();
		expect(await plan.row()).toMatchObject(planned);

		plan.renew();
		const applied = {
			stripePriceId: 'price_year',
			scheduledPriceId: null,
			currentPeriodEnd: iso(start + 395 * DAY)
		};
		const applies = () =>
			plan.deliver('customer.subscription.updated', nowSeconds(), { eventId: 'evt_applied' });
		await applies();
		expect(await plan.row()).toMatchObject(applied);
		await applies();
		await stale();
		expect(await plan.row()).toMatchObject(applied);
	});

	test('choosing the plan that runs now undoes a planned switch', async () => {
		const plan = await openHousehold('month', 'active');
		await plan.switchTo('week');
		await plan.switchTo('year');
		expect(await plan.row()).toMatchObject({ scheduledPriceId: 'price_year' });

		await plan.switchTo('month');

		expect(plan.subscription.schedule).toBeNull();
		expect(await plan.row()).toMatchObject({
			stripePriceId: 'price_month',
			scheduledPriceId: null,
			currentPeriodEnd: iso(start + 30 * DAY)
		});
	});
});

describe('cancelling', () => {
	test('wins over a planned switch, which stays gone when the cancellation is undone', async () => {
		const plan = await openHousehold('month', 'active');
		await plan.switchTo('year');

		await plan.cancel(true);
		expect(await plan.row()).toMatchObject({
			status: 'active',
			cancelAtPeriodEnd: true,
			scheduledPriceId: null
		});
		await expect(plan.switchTo('year')).rejects.toMatchObject({ reason: 'plan_cancelled' });

		await plan.cancel(false);
		expect(await plan.row()).toMatchObject({
			stripePriceId: 'price_month',
			cancelAtPeriodEnd: false,
			scheduledPriceId: null
		});
	});

	test('a cancellation that Stripe holds as a date can be undone too', async () => {
		const plan = await openHousehold('month', 'active');
		plan.subscription.cancel_at = plan.item.current_period_end;
		await plan.deliver('customer.subscription.updated', start + 1);
		expect(await plan.row()).toMatchObject({ cancelAtPeriodEnd: true });

		setTime(start + 2);
		await plan.cancel(false);

		expect(await plan.row()).toMatchObject({ cancelAtPeriodEnd: false });
	});

	test('a plan whose payment failed ends at once', async () => {
		const plan = await openHousehold('month', 'active');
		plan.subscription.status = 'past_due';

		await plan.cancel(true);

		expect(await plan.row()).toMatchObject({ status: 'canceled' });
	});
});

describe('withdrawing', () => {
	test('pays back every payment in the period once, also for two requests and a late payment', async () => {
		const plan = await openHousehold('week', 'active');
		await plan.pay();
		plan.renew();
		await plan.pay();
		setTime(start + 13 * DAY);
		await plan.switchTo('year');
		const submittedAt = new Date().toISOString();

		const receipts = await Promise.all([plan.withdraw(), plan.withdraw()]);

		for (const receipt of receipts) {
			expect(receipt).toEqual({
				submittedAt,
				refund: { amountMinor: 200, currency: 'eur' }
			});
		}
		expect(plan.refunded).toEqual(['pi_in_1', 'pi_in_2']);
		expect(await plan.row()).toMatchObject({ status: 'canceled', withdrawalUntil: submittedAt });

		// A bank payment that was still on its way lands days later, and Stripe says so twice.
		setTime(start + 16 * DAY);
		await plan.pay();
		await plan.deliver('invoice.payment_succeeded');
		expect(plan.refunded).toEqual(['pi_in_1', 'pi_in_2', 'pi_in_3']);
	});

	test('ends when the period is over', async () => {
		const plan = await openHousehold('month', 'active');
		await plan.pay();
		expect(await plan.row()).toMatchObject({ withdrawalUntil: iso(start + 20 * DAY) });
		setTime(start + 20 * DAY);

		await expect(plan.withdraw()).rejects.toMatchObject({ reason: 'withdrawal_period_over' });

		expect(plan.refunded).toEqual([]);
		expect(await plan.row()).toMatchObject({ status: 'active' });
	});

	test('the nightly run finishes one that stopped halfway', async () => {
		const plan = await openHousehold('month', 'active');
		await plan.pay();
		plan.failing.add('refund');
		await expect(plan.withdraw()).rejects.toThrow('refund');
		plan.failing.clear();
		// Long after the period, because what counts is when the person asked.
		setTime(start + 40 * DAY);
		const settle = () =>
			settlePendingWithdrawals({
				stripe: plan.stripe,
				repository,
				now: new Date().toISOString()
			});

		expect(await settle()).toEqual({ settled: 1, pending: 0 });
		expect(await settle()).toEqual({ settled: 0, pending: 0 });

		expect(plan.refunded).toEqual(['pi_in_1']);
	});
});

describe('deleting the household', () => {
	test('after the period it ends the plan and pays nothing back', async () => {
		const plan = await openHousehold('year', 'active');
		await plan.pay();
		setTime(start + 21 * DAY);

		expect(await plan.remove()).toMatchObject({ state: 'recoverable', refundedAmountMinor: 0 });

		expect(plan.subscription.status).toBe('canceled');
		expect(plan.refunded).toEqual([]);
	});

	test('within the period it pays everything back, also when the first try fails', async () => {
		const plan = await openHousehold('year', 'active');
		await plan.pay();
		setTime(start + 5 * DAY);
		plan.failing.add('refund');
		await expect(plan.remove()).rejects.toThrow('refund');
		expect(await repository.deletionRequest(plan.householdId)).toMatchObject({ state: 'failed' });
		plan.failing.clear();

		expect(await plan.remove()).toMatchObject({
			state: 'recoverable',
			refundedAmountMinor: 3_000,
			currency: 'eur'
		});

		expect(plan.refunded).toEqual(['pi_in_1']);
	});
});

test('someone who doesn’t pay for the plan can do none of it', async () => {
	const plan = await openHousehold('month', 'active');
	await plan.pay();
	const before = structuredClone(plan.subscription);

	for (const attempt of [
		() => plan.switchTo('year', 'user_bob'),
		() => plan.cancel(true, 'user_bob'),
		() => plan.withdraw('user_bob'),
		() => plan.remove('user_bob')
	]) {
		await expect(attempt()).rejects.toMatchObject({ reason: 'billing_owner_required' });
	}

	expect(plan.subscription).toEqual(before);
	expect(plan.refunded).toEqual([]);
});

describe('the period to withdraw', () => {
	const paid = (day: number, priceId: string, subscriptionId = 'sub_now'): PlanPayment => ({
		invoiceId: `in_${day}`,
		subscriptionId,
		priceId,
		paidAt: start + day * DAY,
		amountMinor: 100,
		currency: 'eur'
	});
	test.each([
		{ name: 'has no end before the first payment', payments: [], day: 90, from: null, until: null },
		{
			name: 'starts at the first payment',
			payments: [paid(30, 'month')],
			day: 49,
			from: 30,
			until: 50
		},
		{
			name: 'does not start again at a renewal',
			payments: [paid(0, 'week'), paid(7, 'week'), paid(14, 'week'), paid(21, 'week')],
			day: 22,
			from: 'over',
			until: 20
		},
		{
			name: 'starts again when a switch is paid, for what was paid since',
			payments: [paid(0, 'month'), paid(30, 'year')],
			day: 31,
			from: 30,
			until: 50
		},
		{
			name: 'goes back to the first payment while that period is still open',
			payments: [paid(0, 'week'), paid(7, 'month')],
			day: 19,
			from: 0,
			until: 27
		},
		{
			name: 'starts for a new subscription at the same price',
			payments: [paid(0, 'month', 'sub_before'), paid(60, 'month')],
			day: 61,
			from: 60,
			until: 80
		}
	])('$name', ({ payments, day, from, until }) => {
		expect(openWithdrawal(payments, 'sub_now', iso(start + day * DAY))).toEqual(
			from === 'over' ? null : { refundFrom: from === null ? null : start + Number(from) * DAY }
		);
		expect(withdrawalDeadline(payments)).toBe(until === null ? null : iso(start + until * DAY));
	});
});
