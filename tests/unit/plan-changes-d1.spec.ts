import { Miniflare } from 'miniflare';
import type Stripe from 'stripe';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';

import {
	BillingRepository,
	createMaalCheckout,
	deleteHousehold,
	loadBillingProjection,
	MAAL_PRICE_LOOKUP_KEYS,
	openWithdrawal,
	processStripeWebhook,
	recoverDeletedHousehold,
	setPlanCancellation,
	settlePendingWithdrawals,
	startMaalTrial,
	switchPlan,
	transferBillingOwnership,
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
		.prepare(
			`INSERT INTO users (workos_user_id) VALUES
			 ('user_alice'), ('user_bob'), ('user_second')`
		)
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

/** A household that `payer` pays for, and the part of Stripe that its plan touches. */
const openHousehold = async (
	interval: Interval,
	status: 'trialing' | 'active',
	payer = 'user_alice'
) => {
	const suffix = (households += 1);
	const householdId = `org_${suffix}`;
	const id = `sub_${suffix}`;
	const customer = `cus_${suffix}`;
	const end = start + (status === 'trialing' ? 30 : periodDays[interval]) * DAY;
	const subscription = {
		id,
		object: 'subscription',
		created: start,
		status: status as Stripe.Subscription.Status,
		customer,
		metadata: { householdId, workosUserId: payer },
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
	/** Every subscription of this household's one Stripe customer. */
	const subscriptions = new Map([[id, subscription]]);
	const invoices: { id: string; of: string; price: string; paidAt: number; amount: number }[] = [];
	const refunded: string[] = [];
	const failing = new Set<string>();
	const step = async (name: string) => {
		await new Promise((resolve) => setImmediate(resolve));
		if (failing.has(name)) throw new Error(`Stripe ${name} failed`);
	};
	const stripe = {
		prices: {
			retrieve: async (priceId: string) => price(priceId.slice(6) as Interval),
			list: async () => ({ data: [price('month')] })
		},
		customers: {
			retrieve: async (key: string) => ({ id: key }),
			create: async () => ({ id: customer }),
			update: async () => {},
			listPaymentMethods: async () => ({ data: [] })
		},
		checkout: { sessions: { create: async () => ({ url: 'https://checkout.test' }) } },
		subscriptions: {
			retrieve: async (key: string) => structuredClone(subscriptions.get(key)),
			list: async () => ({ data: structuredClone([...subscriptions.values()]) }),
			update: async (key: string, change: Stripe.SubscriptionUpdateParams) => {
				await step('update');
				if (change.metadata) Object.assign(subscriptions.get(key)!.metadata, change.metadata);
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
			cancel: async (key: string) => {
				await step('cancel');
				const target = subscriptions.get(key)!;
				if (target.status === 'canceled') throw new Error('No such subscription');
				target.status = 'canceled';
				return structuredClone(target);
			}
		},
		subscriptionSchedules: {
			create: async () => {
				await step('schedule');
				if (subscription.schedule) throw new Error('already has a schedule');
				const phase = {
					start_date: item.current_period_start,
					end_date: item.current_period_end,
					items: [{ price: item.price.id }]
				};
				subscription.schedule = { id: 'sched', phases: [phase], current_phase: phase };
				return structuredClone(subscription.schedule);
			},
			update: async (_: string, { phases }: { phases: Phase[] }) => {
				await step('schedule');
				const [current, next] = phases;
				// Stripe refuses to move the start of the phase that runs.
				expect(current!.start_date).toBe(subscription.schedule!.current_phase.start_date);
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
			list: async (asked: Stripe.InvoiceListParams) => ({
				data: invoices
					.filter(({ of }) => !asked.subscription || asked.subscription === of)
					.map(({ id: invoiceId, of, price: priceId, paidAt, amount }) => ({
						id: invoiceId,
						created: paidAt,
						amount_paid: amount,
						currency: 'eur',
						status_transitions: { paid_at: paidAt },
						parent: { subscription_details: { subscription: of } },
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
		{ eventId = crypto.randomUUID() as string, seen = null as object | null, of = id } = {}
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
						? { object: 'invoice', parent: { subscription_details: { subscription: of } } }
						: { ...structuredClone(subscriptions.get(of)!), object: 'subscription' }
				}
			} as unknown as Stripe.Event,
			receivedAt: new Date().toISOString()
		});
	/** Someone pays for the running period. Stripe tells Maal, unless its webhook is `late`. */
	const pay = async (of = subscription, { late = false, amount = NaN } = {}) => {
		const { price: paidPrice } = of.items.data[0]!;
		invoices.push({
			id: `in_${invoices.length + 1}`,
			of: of.id,
			price: paidPrice.id,
			paidAt: nowSeconds(),
			amount: Number.isNaN(amount) ? paidPrice.unit_amount : amount
		});
		if (!late) await deliver('invoice.paid', nowSeconds(), { of: of.id });
	};
	/** The cancelled plan reaches its end. */
	const runOut = async () => {
		subscription.status = 'canceled';
		await deliver('customer.subscription.deleted');
	};
	/** Someone finishes a new checkout with the same customer. */
	const subscribe = (to: Interval, workosUserId: string) => {
		const next = {
			...structuredClone(subscription),
			id: `${id}_${subscriptions.size + 1}`,
			created: nowSeconds(),
			status: 'active' as const,
			metadata: { householdId, workosUserId },
			cancel_at_period_end: false,
			items: {
				data: [
					{
						id: 'si_next',
						price: price(to),
						current_period_start: nowSeconds(),
						current_period_end: nowSeconds() + periodDays[to] * DAY
					}
				]
			}
		};
		subscriptions.set(next.id, next);
		return next;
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
	const who = (workosUserId = payer) => ({ stripe, repository, householdId, workosUserId });

	await repository.database.batch([
		repository.database
			.prepare('INSERT OR IGNORE INTO users (workos_user_id) VALUES (?)')
			.bind(payer),
		repository.database
			.prepare('INSERT INTO households (household_id) VALUES (?)')
			.bind(householdId)
	]);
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
		runOut,
		subscribe,
		subscriptions,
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
		remove: (by = payer) =>
			deleteHousehold({
				stripe,
				repository,
				householdId,
				requesterUserId: by,
				now: new Date().toISOString()
			}),
		/** Hands the paying over to someone who manages the household too. */
		handOver: async (newUserId: string) => {
			await repository.database.batch([
				repository.database
					.prepare('INSERT OR IGNORE INTO users (workos_user_id) VALUES (?)')
					.bind(newUserId),
				repository.database
					.prepare(
						`INSERT INTO household_memberships
						 (membership_id, household_id, workos_user_id, role_slug, permissions, status,
						  workos_created_at, last_verified_at)
						 VALUES (?1, ?2, ?3, 'admin', '[]', 'active', ?4, ?4)`
					)
					.bind(crypto.randomUUID(), householdId, newUserId, iso(start))
			]);
			await transferBillingOwnership({
				stripe,
				repository,
				householdId,
				currentUserId: payer,
				newUserId,
				now: new Date().toISOString()
			});
		},
		/** Asks for the payment page of a new plan. Nobody here has a trial left. */
		checkout: async (by?: string, refundsForgivenOn?: string) => {
			await repository.database
				.prepare(
					`INSERT OR IGNORE INTO billing_trial_claims
					 (id, workos_user_id, household_id, state, reserved_at, started_at)
					 VALUES (?1, ?1, ?2, 'started', ?3, ?3)`
				)
				.bind(`claim_${householdId}`, householdId, iso(start))
				.run();
			return createMaalCheckout({
				...who(by),
				productId: 'prod_maal',
				email: 'someone@example.test',
				priceId: 'price_month',
				origin: 'https://maal.test',
				idempotencyKey: crypto.randomUUID(),
				refundsForgivenOn,
				now: new Date().toISOString()
			});
		},
		/** What the plan page hears. */
		status: (by?: string, refundsForgivenOn?: string) =>
			loadBillingProjection({
				...who(by),
				productId: 'prod_maal',
				billingGrant: undefined,
				refundsForgivenOn,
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

test('a planned switch stays when replacing it fails, and then gives way to the new one', async () => {
	const plan = await openHousehold('month', 'active');
	await plan.switchTo('year');
	plan.failing.add('schedule');
	await expect(plan.switchTo('week')).rejects.toThrow('schedule');
	expect(await plan.row()).toMatchObject({ scheduledPriceId: 'price_year' });
	expect(plan.subscription.schedule?.phases[1]?.items).toEqual([
		{ price: 'price_year', quantity: 1 }
	]);
	plan.failing.clear();

	await plan.switchTo('week');

	expect(await plan.row()).toMatchObject({ scheduledPriceId: 'price_week' });
	plan.renew();
	expect(plan.item.price.id).toBe('price_week');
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

	test.each([
		{ by: 'user_bob', late: false, refunded: 'pi_in_2', amountMinor: 300 },
		{ by: 'user_alice', late: true, refunded: 'pi_in_1', amountMinor: 100 }
	])(
		'pays back only their own plan, when $by withdraws after someone else subscribed (webhook late: $late)',
		async ({ by, late, refunded, amountMinor }) => {
			const plan = await openHousehold('week', 'active');
			await plan.pay();
			await plan.cancel(true);
			setTime(start + 7 * DAY);
			await plan.runOut();
			setTime(start + 8 * DAY);
			await plan.pay(plan.subscribe('month', 'user_bob'), { late });
			setTime(start + 9 * DAY);

			expect(await plan.withdraw(by)).toMatchObject({ refund: { amountMinor } });

			expect(plan.refunded).toEqual([refunded]);
		}
	);

	test('an old plan’s period says nothing about a new plan that nobody paid for yet', async () => {
		const plan = await openHousehold('week', 'active');
		await plan.pay();
		setTime(start + 7 * DAY);
		await plan.runOut();
		setTime(start + 40 * DAY);

		await plan.pay(plan.subscribe('year', 'user_alice'), { amount: 0 });

		expect(await plan.row()).toMatchObject({ status: 'active', withdrawalUntil: null });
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

	test('also ends and pays back a new plan that Maal hasn’t heard of', async () => {
		const plan = await openHousehold('week', 'active');
		await plan.pay();
		setTime(start + 7 * DAY);
		await plan.runOut();
		setTime(start + 40 * DAY);
		const unheard = plan.subscribe('month', 'user_alice');
		await plan.pay(unheard, { late: true });

		expect(await plan.remove()).toMatchObject({ state: 'recoverable', refundedAmountMinor: 300 });

		expect(unheard.status).toBe('canceled');
		expect(plan.refunded).toEqual(['pi_in_2']);
	});

	test('a checkout that completes after it is ended and paid back once', async () => {
		const plan = await openHousehold('week', 'active');
		await plan.pay();
		setTime(start + 30 * DAY);
		await plan.remove();
		const late = plan.subscribe('month', 'user_alice');
		setTime(start + 31 * DAY);

		await plan.pay(late);
		await plan.deliver('checkout.session.completed', nowSeconds(), { of: late.id });
		await plan.deliver('customer.subscription.created', nowSeconds(), { of: late.id });

		expect(late.status).toBe('canceled');
		expect(plan.refunded).toEqual(['pi_in_2']);
		expect(await plan.row()).toMatchObject({
			stripeSubscriptionId: plan.subscription.id,
			status: 'canceled'
		});
	});

	test('also ends a plan whose webhook comes just before the request is stored', async () => {
		const plan = await openHousehold('week', 'active');
		await plan.pay();
		setTime(start + 7 * DAY);
		await plan.runOut();
		setTime(start + 40 * DAY);
		const store = repository.upsertDeletionRequest.bind(repository);
		let paid = false;
		const stored = vi.spyOn(repository, 'upsertDeletionRequest').mockImplementation(async (row) => {
			if (!paid) {
				paid = true;
				await plan.pay(plan.subscribe('month', 'user_alice'));
			}
			await store(row);
		});

		await plan.remove();

		stored.mockRestore();
		expect([...plan.subscriptions.values()].map(({ status }) => status)).toEqual([
			'canceled',
			'canceled'
		]);
		expect(plan.refunded).toEqual(['pi_in_2']);
	});

	test('refuses while someone else has a new plan that Maal hasn’t heard of', async () => {
		const plan = await openHousehold('week', 'active');
		await plan.pay();
		setTime(start + 7 * DAY);
		await plan.runOut();
		setTime(start + 8 * DAY);
		const theirs = plan.subscribe('month', 'user_bob');
		await plan.pay(theirs, { late: true });

		await expect(plan.remove()).rejects.toMatchObject({ reason: 'billing_owner_required' });

		expect(theirs.status).toBe('active');
		expect(plan.refunded).toEqual([]);
		expect(await repository.deletionRequest(plan.householdId)).toBeNull();
	});

	test('after a recovery, only a plan from before it is ended, however late its webhook is', async () => {
		const plan = await openHousehold('week', 'active');
		await plan.pay();
		const recover = () =>
			recoverDeletedHousehold({
				repository,
				householdId: plan.householdId,
				actorUserId: 'user_alice',
				now: new Date().toISOString()
			});
		setTime(start + 30 * DAY);
		await plan.remove();
		setTime(start + 31 * DAY);
		const between = plan.subscribe('month', 'user_alice');
		setTime(start + 32 * DAY);
		await recover();

		setTime(start + 33 * DAY);
		await plan.pay(between);
		expect(between.status).toBe('canceled');
		expect(plan.refunded).toEqual(['pi_in_2']);

		const after = plan.subscribe('month', 'user_alice');
		await plan.pay(after);
		expect(await plan.row()).toMatchObject({ stripeSubscriptionId: after.id, status: 'active' });

		// A second deletion has its own time in between, which starts when it was asked for.
		setTime(start + 40 * DAY);
		await plan.remove();
		expect(await repository.deletionRequest(plan.householdId)).toMatchObject({
			requestedAt: iso(start + 40 * DAY)
		});
	});
});

describe('a new plan after two refunds', () => {
	type Plan = Awaited<ReturnType<typeof openHousehold>>;
	const refused = { reason: 'refunded_twice' };
	const page = { url: 'https://checkout.test' };
	const refundOnce = async (payer: string) => {
		const plan = await openHousehold('week', 'active', payer);
		await plan.pay();
		await plan.withdraw();
		return plan;
	};

	test('is refused to that household, whoever pays, and to nobody else', async () => {
		const plan = await refundOnce('user_first');
		await expect(plan.checkout('user_second')).resolves.toEqual(page);
		setTime(start + DAY);
		await plan.pay(plan.subscribe('week', 'user_second'));
		await plan.withdraw('user_second');

		await expect(plan.checkout('user_third')).rejects.toMatchObject(refused);
		await expect(plan.status('user_third')).resolves.toMatchObject({
			newPlanRefused: true,
			trialAvailable: false
		});

		// Both people got their money back once, so elsewhere each can start one more.
		const elsewhere = await openHousehold('week', 'active', 'user_other');
		await elsewhere.runOut();
		await expect(elsewhere.checkout('user_first')).resolves.toEqual(page);
		expect((await elsewhere.status('user_second')).newPlanRefused).toBeUndefined();
	});

	test.each<{ way: string; counts: boolean; status?: 'trialing'; end: (plan: Plan) => unknown }>([
		{
			way: 'withdrawing',
			counts: true,
			end: async (plan) => {
				await plan.pay();
				await plan.withdraw();
			}
		},
		{
			way: 'deleting the household',
			counts: true,
			end: async (plan) => {
				await plan.pay();
				await plan.remove();
			}
		},
		{
			way: 'withdrawing while the payment is on its way',
			counts: true,
			end: async (plan) => {
				await plan.withdraw();
				await plan.pay();
			}
		},
		{
			way: 'paying, and handing over to someone who withdraws',
			counts: true,
			end: async (plan) => {
				await plan.pay();
				await plan.handOver('user_helper');
				await plan.withdraw('user_helper');
			}
		},
		{
			way: 'withdrawing from a trial',
			counts: false,
			status: 'trialing',
			end: (plan) => plan.withdraw()
		},
		{
			way: 'handing over a trial to someone who pays and withdraws',
			counts: false,
			status: 'trialing',
			end: async (plan) => {
				await plan.handOver('user_payer');
				setTime(nowSeconds() + DAY);
				await plan.pay();
				await plan.withdraw('user_payer');
			}
		}
	])('$way counts for that person in any household: $counts', async (row) => {
		const person = `user of ${row.way}`;
		const fresh = await openHousehold('week', 'active', 'user_other');
		await fresh.runOut();
		for (let round = 1; round <= 2; round += 1) {
			await expect(fresh.checkout(person)).resolves.toEqual(page);
			await row.end(await openHousehold('week', row.status ?? 'active', person));
		}

		if (row.counts) await expect(fresh.checkout(person)).rejects.toMatchObject(refused);
		else await expect(fresh.checkout(person)).resolves.toEqual(page);
	});

	test('is not started by a trial either', async () => {
		await refundOnce('user_no_trial');
		await refundOnce('user_no_trial');
		const { stripe } = await openHousehold('week', 'active', 'user_other');

		await expect(
			startMaalTrial({
				stripe,
				repository,
				productId: 'prod_maal',
				householdId: 'org_without_trial',
				workosUserId: 'user_no_trial',
				email: 'someone@example.test',
				now: new Date().toISOString()
			})
		).rejects.toMatchObject(refused);
		// Onboarding asks this before there is a household, and promises no trial then.
		await expect(repository.trialClaimAvailability('user_no_trial')).resolves.toBe(
			'refunded_twice'
		);
	});

	test('leaves a running plan alone, also one that was paid from a page opened before', async () => {
		const plan = await refundOnce('user_early');
		await expect(plan.checkout()).resolves.toEqual(page);
		await refundOnce('user_early');
		await expect(plan.checkout()).rejects.toMatchObject(refused);

		setTime(start + DAY / 2);
		const paid = plan.subscribe('month', 'user_early');
		await plan.pay(paid);

		expect(await plan.row()).toMatchObject({ stripeSubscriptionId: paid.id, status: 'active' });
		expect((await plan.status()).newPlanRefused).toBeUndefined();
		await plan.switchTo('month');
		await plan.cancel(true);
		await expect(plan.withdraw()).resolves.toMatchObject({ refund: { amountMinor: 300 } });
	});

	test('starts again when support forgives the refunds until a day, and later ones count', async () => {
		await refundOnce('user_forgiven');
		const plan = await refundOnce('user_forgiven');
		const today = iso(start).slice(0, 10);
		await expect(plan.checkout(undefined, '2026-08-31')).rejects.toMatchObject(refused);

		await expect(plan.checkout(undefined, today)).resolves.toEqual(page);
		expect((await plan.status(undefined, today)).newPlanRefused).toBeUndefined();

		setTime(start + DAY);
		await refundOnce('user_forgiven');
		await expect(plan.checkout(undefined, today)).resolves.toEqual(page);
		await refundOnce('user_forgiven');
		await expect(plan.checkout(undefined, today)).rejects.toMatchObject(refused);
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
	const paid = (day: number, priceId: string): PlanPayment => ({
		invoiceId: `in_${day}`,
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
		}
	])('$name', ({ payments, day, from, until }) => {
		expect(openWithdrawal(payments, iso(start + day * DAY))).toEqual(
			from === 'over' ? null : { refundFrom: from === null ? null : start + Number(from) * DAY }
		);
		expect(withdrawalDeadline(payments)).toBe(until === null ? null : iso(start + until * DAY));
	});
});
