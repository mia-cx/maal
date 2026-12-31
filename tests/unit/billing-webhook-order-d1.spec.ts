import { Miniflare } from 'miniflare';
import type Stripe from 'stripe';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { BillingRepository, processStripeWebhook } from '$lib/server/billing/index.js';
import { D1_TEST_WORKER, applyD1Migrations, readD1MigrationFiles } from './d1-test-migrations.js';

let miniflare: Miniflare;
let database: D1Database;
let repository: BillingRepository;

const subscription = (status: Stripe.Subscription.Status = 'active'): Stripe.Subscription =>
	({
		id: 'sub_maal',
		object: 'subscription',
		status,
		customer: 'cus_maal',
		metadata: { householdId: 'org_family', workosUserId: 'user_alice' },
		latest_invoice: 'in_maal',
		cancel_at_period_end: false,
		pause_collection: null,
		items: {
			object: 'list',
			data: [
				{
					id: 'si_maal',
					object: 'subscription_item',
					current_period_start: 1_786_000_000,
					current_period_end: 1_789_000_000,
					price: { id: 'price_maal' }
				}
			],
			has_more: false,
			url: '/v1/subscription_items'
		}
	}) as unknown as Stripe.Subscription;

const event = (input: {
	id: string;
	type: Stripe.Event.Type;
	object: Stripe.Event.Data.Object;
}): Stripe.Event =>
	({
		id: input.id,
		object: 'event',
		api_version: '2026-07-29.preview',
		created: 1_756_000_000,
		data: { object: input.object },
		livemode: false,
		pending_webhooks: 0,
		request: null,
		type: input.type
	}) as Stripe.Event;

beforeEach(async () => {
	miniflare = new Miniflare(D1_TEST_WORKER);
	database = await miniflare.getD1Database('DB');
	await applyD1Migrations(database, await readD1MigrationFiles());
	repository = new BillingRepository(database);
	await database.prepare("INSERT INTO users (workos_user_id) VALUES ('user_alice')").run();
	await database
		.prepare(
			"INSERT INTO households (household_id, created_by_user_id) VALUES ('org_family', 'user_alice')"
		)
		.run();
	await database
		.prepare(
			`INSERT INTO billing_subscriptions
			 (household_id, stripe_customer_id, stripe_subscription_id, stripe_price_id,
			  subscriber_user_id, status, current_period_end)
			 VALUES ('org_family', 'cus_maal', 'sub_maal', 'price_maal', 'user_alice', 'active',
			  '2026-09-22T12:00:00.000Z')`
		)
		.run();
});

afterEach(async () => miniflare.dispose());

describe('canonical Stripe webhook projection', () => {
	test('cannot restore stale service from same-second event payload ordering', async () => {
		let canonical = subscription('canceled');
		const stripe = {
			subscriptions: { retrieve: vi.fn(async () => canonical) }
		} as unknown as Stripe;
		await processStripeWebhook({
			stripe,
			repository,
			productId: 'prod_maal',
			event: event({ id: 'evt_z', type: 'customer.subscription.deleted', object: canonical }),
			receivedAt: '2026-08-22T12:00:01.000Z'
		});
		canonical = subscription('active');
		await processStripeWebhook({
			stripe,
			repository,
			productId: 'prod_maal',
			event: event({ id: 'evt_a', type: 'customer.subscription.updated', object: subscription() }),
			receivedAt: '2026-08-22T12:00:01.000Z'
		});
		await expect(repository.subscription('org_family')).resolves.toMatchObject({
			status: 'canceled',
			lastStripeEventId: 'evt_z'
		});
		expect(stripe.subscriptions.retrieve).toHaveBeenCalledTimes(2);
	});
});
