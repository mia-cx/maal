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
	purgeExpiredHouseholds,
	recoverDeletedHousehold,
	setPlanCancellation,
	settlePendingDoublePayments,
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

/** Stripe's payment page. */
interface Page {
	id: string;
	key: string;
	status: 'open' | 'complete' | 'expired';
	subscription: string | null;
	customer: string;
	price: string;
	success_url: string;
	locale: string;
	metadata: Record<string, string>;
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
			 ('user_alice'), ('user_bob'), ('user_carol'), ('user_second')`
		)
		.run();
	repository = new BillingRepository(database);
});
afterAll(() => miniflare.dispose());
beforeEach(() => void vi.useFakeTimers({ toFake: ['Date'], now: start * 1_000 }));
afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
});

const setTime = (seconds: number) => vi.setSystemTime(seconds * 1_000);
/** Two changes are never in the same millisecond, because each one waits for Stripe. */
const passMoment = () => vi.setSystemTime(Date.now() + 1);
const nowSeconds = () => Math.floor(Date.now() / 1_000);

/** The same service, which waits for `pause` before each of its calls. */
const pausing = <T extends object>(service: T, pause: null | (() => Promise<void>)): T =>
	pause === null
		? service
		: new Proxy(service, {
				get: (target, name) => {
					const member: unknown = Reflect.get(target, name);
					if (typeof member === 'function') {
						return async (...args: unknown[]) => {
							await pause();
							return Reflect.apply(member, target, args) as unknown;
						};
					}
					return typeof member === 'object' && member !== null ? pausing(member, pause) : member;
				}
			});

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
	const pages: Page[] = [];
	const failing = new Set<string>();
	/** What happens once, after Stripe answered a question and before Maal goes on with the answer. */
	const meanwhile = new Map<string, () => Promise<unknown>>();
	const happens = async (question: string) => {
		const go = meanwhile.get(question);
		meanwhile.delete(question);
		await go?.();
	};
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
			create: async (_: unknown, { idempotencyKey }: Stripe.RequestOptions) => ({
				id: `cus:${idempotencyKey}`
			}),
			update: async () => {},
			listPaymentMethods: async () => ({ data: [] })
		},
		checkout: {
			sessions: {
				create: async (
					request: Stripe.Checkout.SessionCreateParams,
					{ idempotencyKey }: Stripe.RequestOptions
				) => {
					await step('page');
					// As in Stripe, the same key brings the same answer, whatever became of the page.
					const known = pages.find(({ key }) => key === idempotencyKey);
					if (known) return { ...known, status: 'open', url: `https://checkout.test/${known.id}` };
					const page: Page = {
						id: `cs_${suffix}_${pages.length + 1}`,
						key: idempotencyKey!,
						status: 'open',
						subscription: null,
						customer: request.customer!,
						price: request.line_items![0]!.price!,
						success_url: request.success_url!,
						locale: request.locale!,
						metadata: request.metadata as Record<string, string>
					};
					pages.push(page);
					return { ...page, url: `https://checkout.test/${page.id}` };
				},
				retrieve: async (key: string) => {
					const page = pages.find((candidate) => candidate.id === key)!;
					return { ...page, url: page.status === 'open' ? `https://checkout.test/${key}` : null };
				},
				expire: async (key: string) => {
					await step('expire');
					const page = pages.find((candidate) => candidate.id === key)!;
					if (page.status !== 'open') throw new Error('Only open sessions can be expired.');
					page.status = 'expired';
					// Stripe ends the subscription of a payment that was started and never made.
					const started = subscriptions.get(page.subscription ?? '');
					if (started) started.status = 'incomplete_expired';
					return { ...page, url: null };
				}
			}
		},
		subscriptions: {
			retrieve: async (key: string) => {
				const answer = structuredClone(subscriptions.get(key));
				await happens(`subscription ${key}`);
				return answer;
			},
			list: async (asked: Stripe.SubscriptionListParams) => ({
				data: structuredClone(
					[...subscriptions.values()].filter((row) => row.customer === asked.customer)
				)
			}),
			create: async (request: Stripe.SubscriptionCreateParams) => {
				const { workosUserId } = request.metadata as Record<string, string>;
				const trial = subscribe('month', workosUserId!, request.customer);
				trial.status = 'trialing';
				return structuredClone(trial);
			},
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
			list: async (asked: Stripe.InvoiceListParams) => {
				await happens(`invoices ${asked.subscription}`);
				return {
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
				};
			}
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
		{
			eventId = crypto.randomUUID() as string,
			seen = null as object | null,
			of = id,
			/** Runs before every question to Stripe and D1, so other events can come in between. */
			pause = null as null | (() => Promise<void>)
		} = {}
	) =>
		processStripeWebhook({
			stripe: seen
				? ({ ...stripe, subscriptions: { retrieve: async () => seen } } as unknown as Stripe)
				: pausing(stripe, pause),
			repository: pausing(repository, pause),
			productId: 'prod_maal',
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
	/** Someone finishes a new checkout, with the same customer unless it names another. */
	const subscribe = (to: Interval, workosUserId: string, customerId = customer) => {
		const next = {
			...structuredClone(subscription),
			id: `${id}_${subscriptions.size + 1}`,
			customer: customerId,
			created: nowSeconds(),
			status: 'active' as Stripe.Subscription.Status,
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
	/** Someone pays on the page at `url`. Stripe refuses that once the page ended. */
	const payOn = async ({ url }: { url: string }, options: { late?: boolean } = {}) => {
		const page = pages.find((candidate) => url.endsWith(`/${candidate.id}`))!;
		if (page.status !== 'open') throw new Error('This page has expired.');
		const interval = page.price.slice(6) as Interval;
		const bought = subscribe(interval, page.metadata.workosUserId!, page.customer);
		Object.assign(page, { status: 'complete', subscription: bought.id });
		await pay(bought, options);
		return bought;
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
		meanwhile,
		deliver,
		pay,
		renew,
		runOut,
		subscribe,
		subscriptions,
		pages,
		payOn,
		startTrial: (workosUserId: string) =>
			startMaalTrial({
				...who(workosUserId),
				productId: 'prod_maal',
				email: 'someone@example.test',
				now: new Date().toISOString()
			}),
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
		remove: (by = payer, pause: null | (() => Promise<void>) = null) =>
			deleteHousehold({
				stripe: pausing(stripe, pause),
				repository: pausing(repository, pause),
				productId: 'prod_maal',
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
		checkout: async (by?: string, refundsForgivenOn?: string, to: Interval = 'month') => {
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
				priceId: `price_${to}`,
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

	/** A household that never had a plan, with a payment page open for `payer`. */
	const beforeFirstPlan = async (payer: string) => {
		setTime(start);
		const plan = await openHousehold('week', 'active', payer);
		await plan.runOut();
		await repository.database
			.prepare('DELETE FROM billing_subscriptions WHERE household_id = ?')
			.bind(plan.householdId)
			.run();
		setTime(start + DAY);
		return { plan, page: await plan.checkout(payer) };
	};
	type FirstPlan = Awaited<ReturnType<typeof beforeFirstPlan>>;
	const hearAll = async ({ plan }: FirstPlan, of: string) => {
		for (const type of [
			'customer.subscription.created',
			'checkout.session.completed',
			'customer.subscription.updated',
			'invoice.paid'
		]) {
			await plan.deliver(type, nowSeconds(), { of });
		}
	};
	/** Runs `pause` before one more call each time, until there is no call left to wait for. */
	const atEveryMoment = async (
		round: (moment: number, pauseAt: (go: () => Promise<unknown>) => () => Promise<void>) => unknown
	) => {
		let waits = true;
		for (let moment = 1; waits; moment += 1) {
			let calls = 0;
			await round(moment, (go) => async () => {
				calls += 1;
				if (calls === moment) await go();
			});
			waits = calls >= moment;
		}
	};
	/** What must be true once the household is deleted and someone brings it back. */
	const expectNothingLeft = async (first: FirstPlan, bought: string, moment: number) => {
		const { plan } = first;
		setTime(nowSeconds() + 60);
		await plan.deliver('customer.subscription.deleted', nowSeconds(), { of: bought });
		await hearAll(first, bought);
		expect(plan.subscriptions.get(bought)!.status, `call ${moment}`).toBe('canceled');
		expect(plan.refunded, `call ${moment}`).toEqual(['pi_in_1']);
		await recoverDeletedHousehold({
			repository,
			householdId: plan.householdId,
			actorUserId: 'user_alice',
			now: new Date().toISOString()
		});
		expect((await plan.status()).capability.state, `call ${moment}`).toBe('disabled');
	};

	test('ends and pays back the first plan, whenever its payment comes through', async () => {
		let paidRounds = 0;
		await atEveryMoment(async (moment, pauseAt) => {
			const payer = `user_quick_${moment}`;
			const first = await beforeFirstPlan(payer);
			const { plan, page } = first;
			let bought: string | null = null;
			const pay = async () => {
				// Once the deletion ended the page, nobody can pay on it.
				if (plan.pages[0]!.status !== 'open') return;
				setTime(nowSeconds() + 1);
				bought = (await plan.payOn(page)).id;
				await hearAll(first, bought);
			};

			const deletion = await plan.remove(payer, pauseAt(pay));

			if (!bought) return expect(deletion).toMatchObject({ refundedAmountMinor: 0 });
			paidRounds += 1;
			expect(deletion, `call ${moment}`).toMatchObject({
				state: 'recoverable',
				refundedAmountMinor: 300
			});
			await expectNothingLeft(first, bought, moment);
		});
		expect(paidRounds).toBeGreaterThan(2);
	});

	test('ends and pays back the first plan, wherever news of its payment waits', async () => {
		await atEveryMoment(async (moment, pauseAt) => {
			const payer = `user_slow_${moment}`;
			const first = await beforeFirstPlan(payer);
			const { plan, page } = first;
			const bought = await plan.payOn(page, { late: true });
			let deleted = false;
			const remove = async () => {
				setTime(nowSeconds() + 1);
				await plan.remove(payer);
				deleted = true;
			};

			await plan.deliver('invoice.paid', nowSeconds(), { of: bought.id, pause: pauseAt(remove) });
			if (!deleted) await remove();

			await expectNothingLeft(first, bought.id, moment);
		});
	});

	test('still refuses while someone else pays, whenever their payment comes through', async () => {
		let paidRounds = 0;
		await atEveryMoment(async (moment, pauseAt) => {
			const first = await beforeFirstPlan(`user_other_payer_${moment}`);
			const { plan, page } = first;
			let bought: string | null = null;
			const pay = async () => {
				if (plan.pages[0]!.status !== 'open') return;
				setTime(nowSeconds() + 1);
				bought = (await plan.payOn(page)).id;
				await hearAll(first, bought);
			};

			const answer = await plan.remove('user_alice', pauseAt(pay)).catch((cause: unknown) => cause);

			if (!bought) return expect(answer).toMatchObject({ state: 'recoverable' });
			paidRounds += 1;
			expect(answer, `call ${moment}`).toMatchObject({ reason: 'billing_owner_required' });
			expect(await plan.row()).toMatchObject({ stripeSubscriptionId: bought, status: 'active' });
			expect(plan.refunded).toEqual([]);
			expect(await repository.deletionRequest(plan.householdId)).toBeNull();
		});
		expect(paidRounds).toBeGreaterThan(2);
	});

	test('trying again after a failed refund pays back the first plan too', async () => {
		const first = await beforeFirstPlan('user_again');
		const { plan, page } = first;
		const bought = await plan.payOn(page, { late: true });
		plan.failing.add('refund');
		await expect(plan.remove('user_again')).rejects.toThrow('refund');
		plan.failing.clear();

		expect(await plan.remove('user_again')).toMatchObject({
			state: 'recoverable',
			refundedAmountMinor: 300
		});

		await expectNothingLeft(first, bought.id, 0);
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

	test('leaves a subscription for something else alone, also one that is new after it', async () => {
		const plan = await openHousehold('month', 'active');
		const other = (workosUserId: string) => {
			const sold = plan.subscribe('month', workosUserId);
			sold.items.data[0]!.price = { ...price('month'), product: 'prod_other' };
			return sold;
		};
		const before = other('user_bob');
		await plan.pay(before, { late: true });
		await plan.remove();
		setTime(start + DAY);
		const after = other('user_bob');
		await plan.pay(after);
		setTime(start + 40 * DAY);
		await purgeExpiredHouseholds({
			stripe: plan.stripe,
			repository,
			productId: 'prod_maal',
			now: new Date().toISOString(),
			deleteWorkOSOrganization: async () => {}
		});

		expect(await repository.deletionRequest(plan.householdId)).toMatchObject({ state: 'purged' });
		expect([plan.subscription, before, after].map(({ status }) => status)).toEqual([
			'canceled',
			'active',
			'active'
		]);
		expect(plan.refunded).toEqual([]);
	});

	test('pays nothing back for a former plan whose slow news comes after it', async () => {
		const plan = await openHousehold('week', 'active');
		await plan.pay();
		setTime(start + 7 * DAY);
		plan.meanwhile.set(`subscription ${plan.subscription.id}`, async () => {
			await plan.runOut();
			setTime(start + 8 * DAY);
			await plan.pay(plan.subscribe('month', 'user_carol', 'cus_carol'));
			setTime(start + 9 * DAY);
			await plan.remove('user_carol');
		});

		await plan.deliver('customer.subscription.updated');

		expect(plan.refunded).toEqual(['pi_in_2']);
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
	const page = { url: expect.stringContaining('https://checkout.test/') };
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

/** A household whose plan is over, so its managers can start a new one. Anna paid for that plan. */
const withoutPlan = async () => {
	const plan = await openHousehold('week', 'active', 'user_anna');
	setTime(start + 7 * DAY);
	await plan.runOut();
	setTime(start + 8 * DAY);
	return plan;
};
const open = (plan: { pages: Page[] }) => plan.pages.filter(({ status }) => status === 'open');

describe('one payment page per household', () => {
	test('the same person comes back to their page, and another price or person ends it', async () => {
		const plan = await withoutPlan();
		const first = await plan.checkout();
		expect(await plan.checkout()).toEqual(first);

		const yearly = await plan.checkout(undefined, undefined, 'year');
		expect(open(plan)).toEqual([expect.objectContaining({ price: 'price_year' })]);
		await expect(plan.payOn(first)).rejects.toThrow('expired');

		await plan.checkout('user_bob');
		await expect(plan.payOn(yearly)).rejects.toThrow('expired');
		expect(open(plan)).toEqual([
			expect.objectContaining({ metadata: expect.objectContaining({ workosUserId: 'user_bob' }) })
		]);
		// Stripe shows the email and card of the customer, so Bob never gets the one of Anna.
		expect(open(plan)[0]!.customer).not.toBe(plan.subscription.customer);
	});

	test('a page that Stripe ended by itself gives way to a new one', async () => {
		const plan = await withoutPlan();
		const first = await plan.checkout();
		plan.pages[0]!.status = 'expired';

		const second = await plan.checkout();

		expect(second).not.toEqual(first);
		await expect(plan.payOn(second)).resolves.toMatchObject({ status: 'active' });
	});

	test.each([
		['two people', 'user_anna', 'user_bob'],
		['two tabs', 'user_anna', 'user_anna']
	])('%s at the same moment leave one page', async (_, ...people) => {
		const plan = await withoutPlan();

		const given = await Promise.all(people.map((person) => plan.checkout(person)));

		expect(open(plan)).toHaveLength(1);
		expect(given.map(({ url }) => url)).toContain(`https://checkout.test/${open(plan)[0]!.id}`);
	});

	test.each([
		{ paid: 'before the second is asked for', during: false },
		{ paid: 'just before Stripe can end it', during: true }
	])('a first page paid $paid refuses the second, before its webhook', async ({ during }) => {
		const plan = await withoutPlan();
		const first = await plan.checkout();
		if (during) {
			const { sessions } = plan.stripe.checkout;
			const expire = sessions.expire.bind(sessions);
			sessions.expire = (async (id: string) => {
				await plan.payOn(first, { late: true });
				return expire(id);
			}) as typeof sessions.expire;
		} else {
			await plan.payOn(first, { late: true });
		}

		await expect(plan.checkout('user_bob')).rejects.toMatchObject({ reason: 'already_subscribed' });

		expect(open(plan)).toEqual([]);
	});

	test('a page that can’t be ended stays the only one', async () => {
		const plan = await withoutPlan();
		await plan.checkout();
		plan.failing.add('expire');

		await expect(plan.checkout('user_bob')).rejects.toThrow('expire');

		expect(plan.pages).toHaveLength(1);
	});

	test('a payment that was refused by the bank doesn’t keep anyone from trying again', async () => {
		const plan = await withoutPlan();
		const first = await plan.checkout();
		// Stripe starts the subscription when someone presses the button, before the bank says yes.
		const started = plan.subscribe('month', 'user_anna', plan.pages[0]!.customer);
		started.status = 'incomplete';
		plan.pages[0]!.subscription = started.id;
		await plan.deliver('customer.subscription.created', nowSeconds(), { of: started.id });

		expect(await plan.checkout()).toEqual(first);
		const bought = await plan.payOn(await plan.checkout('user_bob'));

		expect(started.status).toBe('incomplete_expired');
		expect(await plan.row()).toMatchObject({ stripeSubscriptionId: bought.id, status: 'active' });
		expect(plan.refunded).toEqual([]);
	});

	test('a trial or deleting the household ends the page too', async () => {
		const trying = await withoutPlan();
		await trying.checkout();
		await repository.database.prepare('DELETE FROM billing_trial_claims').run();
		await trying.startTrial('user_second');
		expect(open(trying)).toEqual([]);

		const leaving = await withoutPlan();
		await leaving.checkout();
		await leaving.remove();
		expect(open(leaving)).toEqual([]);
	});
});

describe('a second payment for the same household', () => {
	type Plan = Awaited<ReturnType<typeof openHousehold>>;
	/** Everything Stripe says about a new subscription. */
	const news = [
		'customer.subscription.created',
		'customer.subscription.updated',
		'checkout.session.completed',
		'invoice.paid',
		'invoice.payment_succeeded'
	];
	const hearAll = async (plan: Plan, of: string, types = news) => {
		for (const type of types) await plan.deliver(type, nowSeconds(), { of });
	};
	const settle = (plan: Plan) =>
		settlePendingDoublePayments({ stripe: plan.stripe, repository, now: new Date().toISOString() });

	test.each([
		['in order', news],
		['in another order', news.toReversed()],
		['twice', [...news, ...news]]
	])('ends and is paid back once, when Stripe says so %s', async (_, types) => {
		const plan = await openHousehold('month', 'active');
		await plan.pay();
		const before = [structuredClone(plan.subscription), await plan.row()];
		setTime(start + DAY);
		const second = plan.subscribe('year', 'user_bob', 'cus_bob');
		await plan.pay(second, { late: true });

		await hearAll(plan, second.id, types);
		await plan.deliver('customer.subscription.deleted', nowSeconds(), { of: second.id });

		expect(second.status).toBe('canceled');
		expect(plan.refunded).toEqual(['pi_in_2']);
		expect([plan.subscription, await plan.row()]).toEqual(before);
		expect(await settle(plan)).toEqual({ settled: 0, pending: 0 });
		// Only the one who paid twice hears about it.
		expect((await plan.status('user_bob')).paidBack).toEqual({
			amountMinor: 3_000,
			currency: 'eur'
		});
		expect((await plan.status('user_alice')).paidBack).toBeUndefined();
	});

	test('of two that arrive at the same moment, one stays', async () => {
		const plan = await withoutPlan();
		const both = [
			plan.subscribe('month', 'user_alice'),
			plan.subscribe('month', 'user_bob', 'cus_bob')
		];
		for (const one of both) await plan.pay(one, { late: true });

		await Promise.all(both.map(({ id }) => plan.deliver('invoice.paid', nowSeconds(), { of: id })));

		const kept = both.filter(({ status }) => status === 'active');
		expect(kept).toHaveLength(1);
		expect(await plan.row()).toMatchObject({ stripeSubscriptionId: kept[0]!.id });
		expect(plan.refunded).toEqual([kept[0] === both[0] ? 'pi_in_2' : 'pi_in_1']);
	});

	test.each(['cancel', 'refund'])(
		'the nightly run finishes it when Stripe fails at the %s',
		async (failure) => {
			const plan = await openHousehold('month', 'active');
			const second = plan.subscribe('year', 'user_bob', 'cus_bob');
			await plan.pay(second, { late: true });
			plan.failing.add(failure);
			await expect(plan.deliver('invoice.paid', nowSeconds(), { of: second.id })).rejects.toThrow(
				failure
			);
			expect(await settle(plan)).toEqual({ settled: 0, pending: 1 });
			plan.failing.clear();
			// The first plan is over by now. The second still goes back, as it was decided.
			await plan.runOut();

			expect(await settle(plan)).toEqual({ settled: 1, pending: 0 });
			await hearAll(plan, second.id);

			expect(second.status).toBe('canceled');
			expect(plan.refunded).toEqual(['pi_in_1']);
			expect(await plan.row()).toMatchObject({ stripeSubscriptionId: plan.subscription.id });
		}
	);

	test('money that arrives after it ended goes back too', async () => {
		const plan = await openHousehold('month', 'active');
		const second = plan.subscribe('year', 'user_bob', 'cus_bob');
		await plan.deliver('customer.subscription.created', nowSeconds(), { of: second.id });
		expect([second.status, plan.refunded]).toEqual(['canceled', []]);

		setTime(start + 3 * DAY);
		await plan.pay(second);

		expect(plan.refunded).toEqual(['pi_in_1']);
		expect((await plan.status('user_bob')).paidBack).toMatchObject({ amountMinor: 3_000 });
	});

	test.each<Stripe.Subscription.Status>([
		'active',
		'trialing',
		'past_due',
		'unpaid',
		'paused',
		'canceled',
		'incomplete',
		'incomplete_expired'
	])(
		'is never a former plan, which is %s when slow news about it goes on after the next plan started',
		async (status) => {
			const plan = await openHousehold('month', 'active', 'user_anna');
			await plan.pay();
			setTime(start + DAY);
			let next = plan.subscription;
			plan.meanwhile.set(`subscription ${plan.subscription.id}`, async () => {
				await plan.runOut();
				next = plan.subscribe('year', 'user_bob', 'cus_bob');
				await plan.pay(next);
				plan.subscription.status = status;
			});

			await plan.deliver('customer.subscription.updated');
			await hearAll(plan, plan.subscription.id);

			expect(plan.refunded).toEqual([]);
			expect([plan.subscription.status, next.status]).toEqual([status, 'active']);
			expect(await plan.row()).toMatchObject({ stripeSubscriptionId: next.id, status: 'active' });
		}
	);

	test('is decided on what Stripe says at that moment, so one that just ended is left alone', async () => {
		const plan = await openHousehold('month', 'active');
		const second = plan.subscribe('year', 'user_bob', 'cus_bob');
		await plan.pay(second, { late: true });
		plan.meanwhile.set(`subscription ${second.id}`, async () => (second.status = 'canceled'));

		await plan.deliver('invoice.paid', nowSeconds(), { of: second.id });

		expect(plan.refunded).toEqual([]);
		expect(await repository.doublePayment(second.id)).toBeNull();
	});

	test('is only one for Maal', async () => {
		const plan = await openHousehold('month', 'active');
		const before = await plan.row();
		const second = plan.subscribe('year', 'user_bob', 'cus_bob');
		await plan.pay(second, { late: true });
		const { price: soldPrice } = second.items.data[0]!;
		second.items.data[0]!.price = { ...soldPrice, product: 'prod_other' };
		await hearAll(plan, second.id);

		expect([second.status, plan.refunded]).toEqual(['active', []]);
		expect(await plan.row()).toEqual(before);
	});

	test('a payment that never became a plan is one, once it is made', async () => {
		const plan = await withoutPlan();
		const unfinished = plan.subscribe('month', 'user_anna');
		unfinished.status = 'incomplete';
		await plan.deliver('customer.subscription.created', nowSeconds(), { of: unfinished.id });
		expect(await plan.row()).toMatchObject({ stripeSubscriptionId: unfinished.id });
		const next = plan.subscribe('year', 'user_bob', 'cus_bob');
		await plan.pay(next);
		unfinished.status = 'active';
		await plan.pay(unfinished);

		expect([unfinished.status, next.status]).toEqual(['canceled', 'active']);
		expect(plan.refunded).toEqual(['pi_in_2']);
	});

	test.each(['a withdrawal', 'another decision'])(
		'is not stored when the first plan is about to end by %s just before',
		async (what) => {
			const plan = await openHousehold('month', 'active', 'user_anna');
			await plan.pay();
			const second = plan.subscribe('year', 'user_bob', 'cus_bob');
			const record = repository.recordDoublePayment.bind(repository);
			vi.spyOn(repository, 'recordDoublePayment').mockImplementationOnce(async (...args) => {
				const row = {
					subscriptionId: plan.subscription.id,
					householdId: plan.householdId
				};
				if (what === 'a withdrawal') {
					await repository.recordWithdrawal(
						{ ...row, submittedAt: iso(start), refundFrom: start },
						'user_anna'
					);
				} else {
					await repository.audit({
						idempotencyKey: `double-payment:${row.subscriptionId}`,
						householdId: row.householdId,
						actorUserId: null,
						eventType: 'double_payment_found',
						occurredAt: iso(start),
						safeDetails: { planSubscriptionId: 'sub_other' }
					});
				}
				return record(...args);
			});

			await plan.pay(second);
			await settlePendingWithdrawals({ stripe: plan.stripe, repository, now: iso(start) });
			await settle(plan);

			expect([plan.subscription.status, second.status]).toEqual(['canceled', 'active']);
			expect(plan.refunded).toEqual(['pi_in_1']);
			expect(await plan.row()).toMatchObject({ stripeSubscriptionId: second.id });
		}
	);

	test('an event that lost its place is not done, also when the Worker stops right after', async () => {
		const plan = await withoutPlan();
		const unfinished = plan.subscribe('month', 'user_anna');
		unfinished.status = 'incomplete';
		const paid = plan.subscribe('year', 'user_bob', 'cus_bob');
		await plan.pay(paid, { late: true });
		const again = () =>
			plan.deliver('invoice.paid', nowSeconds(), { of: paid.id, eventId: 'evt_stopped' });
		plan.meanwhile.set(`invoices ${paid.id}`, async () => {
			await plan.deliver('customer.subscription.created', nowSeconds(), { of: unfinished.id });
			plan.meanwhile.set(`subscription ${paid.id}`, () => Promise.reject(new Error('stopped')));
		});
		vi.spyOn(repository, 'failStripeEvent').mockRejectedValueOnce(new Error('stopped'));
		await expect(again()).rejects.toThrow('stopped');

		await expect(again()).resolves.toBe('processed');

		expect(await plan.row()).toMatchObject({ stripeSubscriptionId: paid.id, status: 'active' });
	});

	test('a subscription for something else never becomes the household’s plan', async () => {
		const plan = await withoutPlan();
		const before = await plan.row();
		const other = plan.subscribe('month', 'user_bob', 'cus_bob');
		other.items.data[0]!.price = { ...price('month'), product: 'prod_other' };

		await plan.pay(other);

		expect([other.status, plan.refunded]).toEqual(['active', []]);
		expect(await plan.row()).toEqual(before);
	});

	/** What D1 can hold when two people pay. In none of these does the household have a plan. */
	const starts: Record<string, (plan: Plan) => Promise<unknown>> = {
		'the other payment, not finished yet': (plan) => plan.runOut(),
		'no plan yet': (plan) =>
			repository.database
				.prepare('DELETE FROM billing_subscriptions WHERE household_id = ?')
				.bind(plan.householdId)
				.run(),
		'a plan that ended': (plan) => plan.runOut(),
		'a plan that ended without Maal knowing': async (plan) => {
			plan.subscription.status = 'canceled';
		},
		'a first payment that was never finished': async (plan) => {
			await plan.runOut();
			const unfinished = plan.subscribe('month', 'user_anna');
			unfinished.status = 'incomplete';
			await plan.deliver('customer.subscription.created', nowSeconds(), { of: unfinished.id });
		}
	};
	// The news that asks the most questions, so there is a pause at each of them.
	test.each(Object.keys(starts))(
		'of two paid from "%s", one stays, wherever news of the other waits',
		async (from) => {
			let waits = true;
			for (let moment = 1; waits; moment += 1) {
				setTime(start);
				const plan = await openHousehold('week', 'active', 'user_anna');
				setTime(start + DAY);
				await starts[from]!(plan);
				setTime(start + 2 * DAY);
				const slow = plan.subscribe('year', 'user_bob', 'cus_bob');
				await plan.pay(slow, { late: true });
				const fast = plan.subscribe('month', 'user_carol', 'cus_carol');
				await plan.pay(fast, { late: true });
				if (from.startsWith('the other')) {
					fast.status = 'incomplete';
					await plan.deliver('customer.subscription.created', nowSeconds(), { of: fast.id });
				}
				let calls = 0;
				const some = ['customer.subscription.updated', 'invoice.paid'];
				const payFast = async () => {
					setTime(nowSeconds() + 1);
					fast.status = 'active';
					await hearAll(plan, fast.id, some);
					setTime(nowSeconds() + 1);
				};
				const pause = async () => {
					calls += 1;
					if (calls === moment) await payFast();
				};

				await plan.deliver('invoice.paid', nowSeconds(), { of: slow.id, pause });
				waits = calls >= moment;
				if (!waits) await payFast();
				await hearAll(plan, slow.id, [...some.toReversed(), ...some]);
				await hearAll(plan, fast.id, some);

				const kept = [slow, fast].filter(({ status }) => status === 'active');
				expect(kept, `paused before call ${moment}`).toHaveLength(1);
				expect(await plan.row()).toMatchObject({ stripeSubscriptionId: kept[0]!.id });
				expect(plan.refunded).toEqual([kept[0] === slow ? 'pi_in_2' : 'pi_in_1']);
				const other = kept[0] === slow ? fast : slow;
				expect(await repository.wasPlan(other.id), `call ${moment}`).toBe(false);
			}
		}
	);

	test('a paid plan still gets its place when an unfinished payment takes it first', async () => {
		const plan = await withoutPlan();
		const unfinished = plan.subscribe('month', 'user_anna');
		unfinished.status = 'incomplete';
		const paid = plan.subscribe('year', 'user_bob', 'cus_bob');
		await plan.pay(paid, { late: true });
		plan.meanwhile.set(`invoices ${paid.id}`, () =>
			plan.deliver('customer.subscription.created', nowSeconds(), { of: unfinished.id })
		);

		await plan.deliver('invoice.paid', nowSeconds(), { of: paid.id });

		expect(await plan.row()).toMatchObject({ stripeSubscriptionId: paid.id, status: 'active' });
		expect([paid.status, plan.refunded]).toEqual(['active', []]);
	});

	test('a paid plan that keeps losing its place fails, so Stripe sends the event again', async () => {
		const plan = await withoutPlan();
		const paid = plan.subscribe('year', 'user_bob', 'cus_bob');
		await plan.pay(paid, { late: true });
		const again = () =>
			plan.deliver('invoice.paid', nowSeconds(), { of: paid.id, eventId: 'evt_unsettled' });
		const lost = vi.spyOn(repository, 'commitStripeProjection').mockResolvedValue();
		await expect(again()).rejects.toMatchObject({ _tag: 'PlanUnsettledError' });
		lost.mockRestore();

		await expect(again()).resolves.toBe('processed');

		expect(await plan.row()).toMatchObject({ stripeSubscriptionId: paid.id, status: 'active' });
	});

	test('a new plan without a known payer doesn’t belong to who paid before', async () => {
		const plan = await withoutPlan();
		const next = plan.subscribe('month', '', 'cus_unknown');

		await plan.pay(next);

		expect(await plan.row()).toMatchObject({
			stripeCustomerId: 'cus_unknown',
			subscriberUserId: null
		});
	});

	test('never counts as one of the two refunds, also when the household is deleted halfway', async () => {
		for (const round of [1, 2]) {
			const plan = await openHousehold('month', 'active', `user_first_${round}`);
			await plan.pay(plan.subscribe('year', 'user_twice', 'cus_twice'));
			expect(plan.refunded).toHaveLength(1);
		}
		const halfway = await openHousehold('month', 'active', 'user_twice');
		const second = halfway.subscribe('year', 'user_twice');
		halfway.failing.add('cancel');
		await expect(halfway.pay(second)).rejects.toThrow('cancel');
		halfway.failing.clear();
		await halfway.remove('user_twice');
		expect(halfway.refunded).toHaveLength(1);

		const elsewhere = await withoutPlan();
		await expect(elsewhere.checkout('user_twice')).resolves.toBeTruthy();
	});

	/** Each has two subscriptions or two prices at some moment, and only one payment for each period. */
	test.each<{
		what: string;
		status?: 'trialing';
		/** What goes back for another reason. */
		withdrawn?: string[];
		go: (plan: Plan) => Promise<string>;
	}>([
		{
			what: 'a switch in a trial',
			status: 'trialing',
			go: async (plan) => {
				await plan.switchTo('year');
				return plan.subscription.id;
			}
		},
		{
			what: 'a switch after a paid period',
			go: async (plan) => {
				await plan.switchTo('year');
				await hearAll(plan, plan.subscription.id);
				plan.renew();
				await plan.pay();
				return plan.subscription.id;
			}
		},
		{
			what: 'a trial that turns into a paid plan',
			status: 'trialing',
			go: async (plan) => {
				plan.renew();
				await plan.pay();
				return plan.subscription.id;
			}
		},
		{
			what: 'a plan handed over to another payer, who renews it',
			go: async (plan) => {
				await plan.handOver('user_new_payer');
				await hearAll(plan, plan.subscription.id);
				plan.renew();
				await plan.pay();
				return plan.subscription.id;
			}
		},
		{
			what: 'a new plan after one that ended, before Maal heard of that end',
			go: async (plan) => {
				setTime(start + 7 * DAY);
				plan.subscription.status = 'canceled';
				setTime(start + 8 * DAY);
				const next = plan.subscribe('month', 'user_bob', 'cus_bob');
				await plan.pay(next);
				return next.id;
			}
		},
		{
			what: 'a new plan after a trial without a card',
			status: 'trialing',
			go: async (plan) => {
				setTime(start + 30 * DAY);
				await plan.runOut();
				const next = plan.subscribe('month', 'user_alice');
				await plan.pay(next);
				return next.id;
			}
		},
		{
			what: 'a new plan after a withdrawal',
			withdrawn: ['pi_in_1'],
			go: async (plan) => {
				await plan.withdraw();
				setTime(start + DAY);
				const next = plan.subscribe('month', 'user_alice');
				await plan.pay(next);
				return next.id;
			}
		},
		{
			what: 'a new plan while Stripe still has to end a withdrawn one',
			withdrawn: ['pi_in_1'],
			go: async (plan) => {
				plan.failing.add('cancel');
				await expect(plan.withdraw()).rejects.toThrow('cancel');
				plan.failing.clear();
				setTime(start + DAY);
				const next = plan.subscribe('month', 'user_bob', 'cus_bob');
				await plan.pay(next);
				return next.id;
			}
		},
		{
			what: 'the first plan for Maal, beside a subscription for something else',
			go: async (plan) => {
				const { price: soldPrice } = plan.item;
				plan.item.price = { ...soldPrice, product: 'prod_other' };
				setTime(start + DAY);
				const next = plan.subscribe('month', 'user_bob', 'cus_bob');
				await plan.pay(next);
				return next.id;
			}
		},
		{
			// It was a second payment when it was made, and is the only plan by the time Maal hears.
			what: 'a payment that Maal hears of after the first plan ended',
			go: async (plan) => {
				setTime(start + 6 * DAY);
				const next = plan.subscribe('month', 'user_bob', 'cus_bob');
				await plan.pay(next, { late: true });
				setTime(start + 7 * DAY);
				await plan.runOut();
				setTime(start + 7 * DAY + 60);
				await plan.deliver('invoice.paid', start + 6 * DAY, { of: next.id });
				return next.id;
			}
		},
		{
			what: 'a new plan while an earlier one never got its first payment',
			go: async (plan) => {
				plan.subscriptions.get(plan.subscription.id)!.status = 'incomplete';
				await plan.deliver('customer.subscription.updated');
				setTime(start + 60);
				const next = plan.subscribe('month', 'user_bob', 'cus_bob');
				await plan.pay(next);
				return next.id;
			}
		}
	])('is never mistaken for $what', async ({ status, withdrawn = [], go }) => {
		const plan = await openHousehold('week', status ?? 'active');
		if (!status) await plan.pay();

		const current = await go(plan);
		setTime(nowSeconds() + 60);
		// Late news about every subscription changes nothing either.
		for (const { id, status: now } of [...plan.subscriptions.values()]) {
			await hearAll(plan, id);
			if (now === 'canceled') {
				await plan.deliver('customer.subscription.deleted', nowSeconds(), { of: id });
			}
		}

		expect(plan.refunded).toEqual(withdrawn);
		const { status: running } = plan.subscriptions.get(current)!;
		expect(running).toMatch(/^(active|trialing)$/);
		expect(await plan.row()).toMatchObject({ stripeSubscriptionId: current, status: running });
		expect(await settle(plan)).toEqual({ settled: 0, pending: 0 });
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
