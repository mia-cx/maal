import { Schema } from 'effect';
import { Miniflare } from 'miniflare';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';

import { HouseholdDiscoveryEntrySchema } from '$lib/domain/household/administration.js';
import { discoverActiveHouseholds as discover } from '$lib/server/auth-slots/discovery.js';
import { readStoredMemberships } from '$lib/server/household-administration/memberships.js';
import { commitBeforeBatch } from './d1-interleave.js';
import { applyD1Migrations, readD1MigrationFiles } from './d1-test-migrations.js';

/** A sign-in that nothing happens during. */
const discoverActiveHouseholds = async (input: Omit<Parameters<typeof discover>[0], 'asked'>) =>
	discover({ ...input, asked: await readStoredMemberships(input.database, input) });

let miniflare: Miniflare;
let database: D1Database;
const now = '2026-08-22T09:00:00.000Z';

beforeEach(async () => {
	miniflare = new Miniflare({
		modules: true,
		script: 'export default { fetch() { return new Response("ok") } }',
		compatibilityDate: '2026-07-15',
		compatibilityFlags: ['nodejs_compat'],
		d1Databases: ['DB']
	});
	database = await miniflare.getD1Database('DB');
	await applyD1Migrations(database, await readD1MigrationFiles());
});

afterEach(async () => miniflare.dispose());

describe('authenticated household discovery', () => {
	test('projects the exact live WorkOS membership and current paid capability for a fresh device', async () => {
		await database.prepare("INSERT INTO users (workos_user_id) VALUES ('user_alice')").run();
		await database.prepare("INSERT INTO households (household_id) VALUES ('org_family')").run();
		await database
			.prepare(
				`INSERT INTO billing_subscriptions
				 (household_id, stripe_customer_id, stripe_subscription_id, stripe_price_id, status,
				  subscriber_user_id, current_period_end)
				 VALUES ('org_family', 'cus_family', 'sub_family', 'price_monthly', 'active',
				         'user_alice', '2026-09-22T09:00:00.000Z')`
			)
			.run();

		const [entry] = await discoverActiveHouseholds({
			database,
			workosUserId: 'user_alice',
			liveMemberships: [
				{
					membershipId: 'membership_alice',
					householdId: 'org_family',
					householdName: 'Family kitchen',
					roleSlug: 'admin',
					permissions: ['households:write', 'meals:read'],
					workosCreatedAt: now
				}
			],
			now
		});

		expect(entry).toMatchObject({
			household: { householdId: 'org_family', name: 'Family kitchen', localOnly: false },
			membership: {
				membershipId: 'membership_alice',
				roleSlug: 'admin',
				permissions: ['households:write', 'meals:read']
			},
			capability: {
				householdId: 'org_family',
				state: 'enabled',
				stripeStatus: 'active',
				stripePriceId: 'price_monthly'
			}
		});
		await expect(
			database
				.prepare(
					'SELECT membership_id, role_slug, permissions FROM household_memberships WHERE household_id = ?'
				)
				.bind('org_family')
				.first()
		).resolves.toMatchObject({
			membership_id: 'membership_alice',
			role_slug: 'admin',
			permissions: JSON.stringify(['households:write', 'meals:read'])
		});
	});

	test('sends the role D1 has when a role change wins at the same time', async () => {
		const answered = (roleSlug: string) => ({
			database,
			workosUserId: 'user_alice',
			liveMemberships: [
				{
					membershipId: 'membership_alice',
					householdId: 'org_family',
					householdName: 'Family kitchen',
					roleSlug,
					permissions: roleSlug === 'admin' ? (['households:write'] as const) : [],
					workosCreatedAt: now
				}
			],
			now
		});
		await discoverActiveHouseholds(answered('member'));

		const [entry] = await discoverActiveHouseholds({
			...answered('member'),
			database: commitBeforeBatch(database, () => discoverActiveHouseholds(answered('admin')))
		});

		expect(entry?.membership).toMatchObject({
			roleSlug: 'admin',
			permissions: ['households:write']
		});
	});

	test('sends a household without a subscription in a shape the device accepts', async () => {
		const entries = await discoverActiveHouseholds({
			database,
			workosUserId: 'user_alice',
			liveMemberships: [
				{
					membershipId: 'membership_alice',
					householdId: 'org_family',
					householdName: 'Family kitchen',
					roleSlug: 'admin',
					permissions: ['households:write', 'meals:read'],
					workosCreatedAt: now
				}
			],
			now
		});

		const received = JSON.parse(JSON.stringify(entries));
		expect(
			Schema.decodeUnknownSync(Schema.Array(HouseholdDiscoveryEntrySchema))(received)
		).toMatchObject([{ household: { name: 'Family kitchen' }, capability: { state: 'disabled' } }]);
	});

	test('sends a grant next to the subscription, so the person who pays can still manage it', async () => {
		await database.prepare("INSERT INTO users (workos_user_id) VALUES ('user_alice')").run();
		await database.prepare("INSERT INTO households (household_id) VALUES ('org_family')").run();
		await database
			.prepare(
				`INSERT INTO billing_subscriptions
				 (household_id, stripe_customer_id, stripe_subscription_id, stripe_price_id, status,
				  subscriber_user_id, current_period_end)
				 VALUES ('org_family', 'cus_family', 'sub_family', 'price_monthly', 'past_due',
				         'user_alice', '2026-08-01T09:00:00.000Z')`
			)
			.run();
		const discover = async () => {
			const entries = await discoverActiveHouseholds({
				database,
				workosUserId: 'user_alice',
				liveMemberships: [
					{
						membershipId: 'membership_alice',
						householdId: 'org_family',
						householdName: 'Family kitchen',
						roleSlug: 'admin',
						permissions: ['households:write', 'meals:read'],
						billingGrant: 'personal'
					}
				],
				now
			});
			return Schema.decodeUnknownSync(Schema.Array(HouseholdDiscoveryEntrySchema))(
				JSON.parse(JSON.stringify(entries))
			)[0];
		};

		expect(await discover()).toMatchObject({
			planGrant: 'personal',
			capability: { state: 'disabled', stripeStatus: 'past_due', subscriberUserId: 'user_alice' }
		});
		await database
			.prepare(
				`INSERT INTO household_deletion_requests
				 (household_id, requester_user_id, state, refunded_amount_minor, requested_at,
				  recoverable_until, updated_at)
				 VALUES ('org_family', 'user_alice', 'recoverable', 0, ?, '2026-10-01T00:00:00.000Z', ?)`
			)
			.bind(now, now)
			.run();
		expect(await discover()).not.toHaveProperty('planGrant');
	});

	test('requires a distinct post-recovery subscription before rediscovering paid capability', async () => {
		await database.prepare("INSERT INTO users (workos_user_id) VALUES ('user_alice')").run();
		await database.prepare("INSERT INTO households (household_id) VALUES ('org_family')").run();
		await database
			.prepare(
				`INSERT INTO billing_subscriptions
				 (household_id, stripe_customer_id, stripe_subscription_id, stripe_price_id, status,
				  current_period_end)
				 VALUES ('org_family', 'cus_family', 'sub_cancelled', 'price_monthly', 'active',
				         '2026-09-22T09:00:00.000Z')`
			)
			.run();
		await database
			.prepare(
				`INSERT INTO household_deletion_requests
				 (household_id, requester_user_id, state, stripe_cancellation_id, requested_at)
				 VALUES ('org_family', 'user_alice', 'recovered', 'sub_cancelled', ?)`
			)
			.bind(now)
			.run();

		const [entry] = await discoverActiveHouseholds({
			database,
			workosUserId: 'user_alice',
			liveMemberships: [
				{
					membershipId: 'membership_alice',
					householdId: 'org_family',
					householdName: 'Family',
					roleSlug: 'member',
					permissions: ['meals:read']
				}
			],
			now
		});

		expect(entry).toMatchObject({
			household: { deletionState: 'active' },
			capability: { state: 'disabled' }
		});

		await database
			.prepare(
				"UPDATE billing_subscriptions SET stripe_subscription_id = 'sub_restarted' WHERE household_id = 'org_family'"
			)
			.run();
		const [restarted] = await discoverActiveHouseholds({
			database,
			workosUserId: 'user_alice',
			liveMemberships: [
				{
					membershipId: 'membership_alice',
					householdId: 'org_family',
					householdName: 'Family',
					roleSlug: 'member',
					permissions: ['meals:read']
				}
			],
			now
		});
		expect(restarted?.capability.state).toBe('enabled');

		await database
			.prepare(
				`UPDATE household_deletion_requests SET stripe_cancellation_id = NULL
				 WHERE household_id = 'org_family'`
			)
			.run();
		await database
			.prepare(
				"UPDATE billing_subscriptions SET stripe_subscription_id = 'sub_first' WHERE household_id = 'org_family'"
			)
			.run();
		const [firstPaid] = await discoverActiveHouseholds({
			database,
			workosUserId: 'user_alice',
			liveMemberships: [
				{
					membershipId: 'membership_alice',
					householdId: 'org_family',
					householdName: 'Family',
					roleSlug: 'member',
					permissions: ['meals:read']
				}
			],
			now
		});
		expect(firstPaid?.capability.state).toBe('enabled');
	});
});
