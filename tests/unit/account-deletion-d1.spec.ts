import type { RequestEvent } from '@sveltejs/kit';
import type { Miniflare } from 'miniflare';
import type Stripe from 'stripe';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const stripeClient = vi.hoisted(() => ({ current: {} as unknown }));
vi.mock('$lib/server/billing/stripe.js', async (importOriginal) => ({
	...(await importOriginal<typeof import('$lib/server/billing/stripe.js')>()),
	createStripeClient: () => stripeClient.current
}));
const listActiveMemberships = vi.hoisted(() => vi.fn(async () => [] as unknown[]));
vi.mock('$lib/server/auth-slots/index.js', async (importOriginal) => ({
	...(await importOriginal<typeof import('$lib/server/auth-slots/index.js')>()),
	authSlotAdapterFor: () => ({
		authenticate: async () => ({
			authenticated: true,
			sessionId: 'session_alice',
			organizationId: null,
			user: { id: 'user_alice', email: 'alice@example.test' }
		}),
		listActiveMemberships
	})
}));

import {
	purgeDeletedAccounts,
	requestAccountDeletion
} from '$lib/server/account-deletion/index.js';
import {
	BillingRepository,
	deleteDepartedCustomers,
	requireBillingActor
} from '$lib/server/billing/index.js';
import {
	D1RemoteDomainPort,
	allMealConflictGroups,
	allRecipeConflictGroups,
	createRecipeAggregate,
	followRecipeAsMeal
} from '$lib/server/domain/remote-port.js';
import type { AuthSlotId } from '$lib/auth-slots/index.js';
import { newPictureId, pictureAddress } from '$lib/domain/pictures.js';
import { authSlotCookieName } from '$lib/server/auth-slots/index.js';
import { runScheduledMaintenance } from '$lib/server/maintenance/index.js';
import { storePicture } from '$lib/server/pictures/store.js';
import type { ReferralIdentity } from '$lib/server/referrals/identity.js';
import { McpKeyRepository, authorizeMcpRequest } from '$lib/server/mcp/index.js';
import { OAuthClientRepository } from '$lib/server/mcp/oauth/clients.js';
import { candidateFromToolRecipe, makeCheckIn } from '$lib/server/mcp/builders.js';
import {
	D1HouseholdSyncRepository,
	bootstrapHouseholdSync,
	handleUserSyncRequest,
	pullHouseholdSync
} from '$lib/server/sync/index.js';

import { PATCH, POST } from '../../src/routes/api/auth-slots/[slot]/account-deletion/+server.js';
import * as session from '../../src/routes/api/auth-slots/[slot]/+server.js';
import * as withdrawal from '../../src/routes/api/auth-slots/[slot]/billing/withdrawal/+server.js';
import { MCP_TEST_DEVICE, createMcpTestDatabase } from './mcp-test-helpers.js';

const alice = 'user_alice';
const bob = 'user_bob';
const shared = 'org_shared';
const solo = 'org_solo';
const requestedAt = '2026-01-01T00:00:00.000Z';
const recoverableUntil = '2026-01-31T00:00:00.000Z';
const afterDeadline = '2026-02-01T00:00:00.000Z';
const deviceId = '01990c69-7f00-7000-8000-000000000001';

/** The billing records the privacy policy says stay. */
const BILLING_RECORDS = [
	'billing_audit_events',
	'billing_trial_claims',
	'household_deletion_requests'
];

let miniflare: Miniflare;
let database: D1Database;

beforeEach(async () => {
	({ miniflare, database } = await createMcpTestDatabase());
});

afterEach(async () => {
	await miniflare.dispose();
});

const run = (sql: string, ...binds: (string | number | null)[]) =>
	database
		.prepare(sql)
		.bind(...binds)
		.run();

const addMember = (householdId: string, userId: string, roleSlug = 'admin') =>
	run(
		`INSERT INTO household_memberships
		 (membership_id, household_id, workos_user_id, role_slug, permissions, status,
		  workos_created_at, last_verified_at)
		 VALUES (?, ?, ?, ?, '["households:write","recipes:read","recipes:write","meals:read","meals:write"]',
		  'active', ?, ?)`,
		`membership_${householdId}_${userId}`,
		householdId,
		userId,
		roleSlug,
		requestedAt,
		requestedAt
	);

const addHousehold = async (householdId: string, members: readonly string[]) => {
	for (const userId of members) {
		await run('INSERT OR IGNORE INTO users (workos_user_id) VALUES (?)', userId);
	}
	await run(
		'INSERT INTO households (household_id, name, created_by_user_id) VALUES (?, ?, ?)',
		householdId,
		householdId,
		members[0]!
	);
	for (const userId of members) await addMember(householdId, userId);
};

const addSubscription = (
	householdId: string,
	subscriber: string,
	overrides: { customer?: string; status?: string; cancelAtPeriodEnd?: number } = {}
) =>
	run(
		`INSERT INTO billing_subscriptions
		 (household_id, stripe_customer_id, stripe_subscription_id, stripe_price_id,
		  subscriber_user_id, status, current_period_end, cancel_at_period_end)
		 VALUES (?, ?, ?, 'price_maal', ?, ?, '2099-01-01T00:00:00.000Z', ?)`,
		householdId,
		overrides.customer ?? `cus_${subscriber}`,
		`sub_${householdId}`,
		subscriber,
		overrides.status ?? 'active',
		overrides.cancelAtPeriodEnd ?? 0
	);

const addFood = (id: string, submitter: string, status: 'in_review' | 'in_production') =>
	run(
		`INSERT INTO foods (id, status, source, submitted_by_user_id) VALUES (?, ?, 'community', ?)`,
		id,
		status,
		submitter
	);
const addFoodName = (id: string, foodId: string, submitter: string) =>
	run(
		`INSERT INTO food_aliases (id, food_id, alias, locale, status, source, submitted_by_user_id)
		 VALUES (?, ?, ?, 'en-US', 'in_review', 'community', ?)`,
		id,
		foodId,
		id,
		submitter
	);

const saveRecipe = async (ownerUserId: string, title: string) =>
	new D1RemoteDomainPort(database, MCP_TEST_DEVICE).writeUserRecipe({
		actorUserId: ownerUserId,
		aggregate: createRecipeAggregate({
			ownerUserId,
			candidate: candidateFromToolRecipe({
				title,
				ingredients: ['1 onion'],
				instructions: ['Simmer for 20 minutes.']
			})
		}),
		conflictGroups: allRecipeConflictGroups,
		operation: 'upsert'
	});

/**
 * Alice shares one household with Bob and has one alone. She has a row in every table that can name
 * her, and Bob's household has a meal that follows her recipe.
 */
const seedAlice = async () => {
	await addHousehold(shared, [alice, bob]);
	await addHousehold(solo, [alice]);
	const port = new D1RemoteDomainPort(database, MCP_TEST_DEVICE);
	const recipe = await saveRecipe(alice, 'Sunday soup');
	const meal = (await port.writeHouseholdMeal({
		actorUserId: alice,
		householdId: shared,
		aggregate: {
			...followRecipeAsMeal({ recipe, householdId: shared, date: '2099-01-01' }),
			plannedCookUserId: alice
		},
		conflictGroups: allMealConflictGroups,
		operation: 'upsert'
	}))!;
	await port.writeHouseholdMeal({
		actorUserId: alice,
		householdId: solo,
		aggregate: followRecipeAsMeal({ recipe, householdId: solo, date: '2099-01-02' }),
		conflictGroups: allMealConflictGroups,
		operation: 'upsert'
	});
	await port.writeMealCheckIn({
		actorUserId: alice,
		householdId: shared,
		aggregate: makeCheckIn({
			existing: null,
			mealId: meal.id,
			reporterUserId: alice,
			verdict: 'repeat',
			cookTimeMinutes: 25,
			reason: null
		})
	});
	await addFood('food_production', alice, 'in_production');
	await addFood('food_unused', alice, 'in_review');
	await run(
		`INSERT INTO user_food_preferences (id, workos_user_id, food_id, preference)
		 VALUES ('preference', ?, 'food_production', 'like')`,
		alice
	);
	await run(
		`INSERT INTO user_food_display_overrides (id, workos_user_id, food_id, locale)
		 VALUES ('food_display', ?, 'food_production', 'en-US')`,
		alice
	);
	await run(
		`INSERT INTO user_unit_display_overrides (id, workos_user_id, base_unit_id, locale, preferred_unit_id)
		 SELECT 'unit_display', ?, base_unit_id, 'en-US', id FROM units WHERE id = 'kilograms'`,
		alice
	);
	await new McpKeyRepository(database).create({
		ownerUserId: alice,
		label: 'Kitchen assistant',
		preset: null,
		grantMode: 'selected',
		scopes: ['meals:read'],
		selectedHouseholdIds: [shared]
	});
	const { client } = await new OAuthClientRepository(database).createOwned({
		ownerUserId: alice,
		name: 'Family agent',
		redirectUris: ['https://agent.example/callback'],
		now: requestedAt
	});
	await run(
		`INSERT INTO mcp_keys (id, owner_user_id, key_hash, label, grant_mode, scopes, oauth_client_id)
		 VALUES ('connection_bob', ?, 'hash_bob', 'Family agent', 'selected', '["meals:read"]', ?)`,
		bob,
		client.id
	);
	await run(
		`INSERT INTO sync_devices (device_id, workos_user_id, last_seen_at, last_app_version, last_protocol_version)
		 VALUES ('device', ?, ?, '1', 1)`,
		alice,
		requestedAt
	);
	await run(
		`INSERT INTO sync_tombstones
		 (audience_kind, audience_id, entity_kind, entity_id, deletion_sequence, deleted_at, expires_at)
		 VALUES ('user', ?, 'recipe', 'gone', 1, ?, '2099-01-01T00:00:00.000Z')`,
		alice,
		requestedAt
	);
	await run(
		`INSERT INTO household_invites (id, household_id, code_hash, created_by_user_id, expires_at)
		 VALUES ('invite', ?, 'hash', ?, '2099-01-01T00:00:00.000Z')`,
		shared,
		alice
	);
	await run(`INSERT INTO referral_links (workos_user_id, code) VALUES (?, 'ALICE2345678')`, alice);
	for (const [id, inviter, invited] of [
		['bob_invited_alice', bob, alice],
		['alice_invited_bob', alice, bob],
		['alice_invited_someone_gone', alice, null]
	] as const) {
		await run(
			`INSERT INTO referrals (id, inviter_user_id, invited_user_id, expires_at, joined_at)
			 VALUES (?, ?, ?, ?, ?)`,
			id,
			inviter,
			invited,
			requestedAt,
			requestedAt
		);
	}
	await addSubscription(shared, alice, { cancelAtPeriodEnd: 1 });
	await run(
		`INSERT INTO billing_trial_claims
		 (id, workos_user_id, household_id, state, reserved_at, started_at)
		 VALUES ('claim', ?, ?, 'started', ?, ?)`,
		alice,
		shared,
		requestedAt,
		requestedAt
	);
	return { recipe, meal };
};

const tableNames = async (): Promise<string[]> =>
	(
		await database
			.prepare(
				`SELECT name FROM sqlite_schema WHERE type = 'table'
				 AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%'`
			)
			.all<{ name: string }>()
	).results.map(({ name }) => name);

const dump = async (): Promise<Record<string, unknown[]>> =>
	Object.fromEntries(
		await Promise.all(
			(await tableNames()).map(async (name) => [
				name,
				(await database.prepare(`SELECT * FROM "${name}" ORDER BY rowid`).all()).results
			])
		)
	);

/** The foods and names people added: the migrations also fill the catalog with the shipped ones. */
const fromPeople = (rows: unknown[] | undefined) =>
	(rows as { source: string }[]).filter(({ source }) => source === 'community');

/** Every table with a value, JSON included, that names the user. */
const tablesNaming = async (userId: string): Promise<string[]> =>
	Object.entries(await dump())
		.filter(([, rows]) => JSON.stringify(rows).includes(userId))
		.map(([name]) => name)
		.sort();

/** WorkOS and Stripe as in-memory doubles. `afterEffect` runs after each call that changed them. */
const providers = (afterEffect: (step: string) => void = () => undefined) => {
	const members = new Map([
		[shared, new Set([alice, bob])],
		[solo, new Set([alice])]
	]);
	const users = new Set([alice, bob]);
	const customers = new Map<string, Record<string, unknown>>([
		[`cus_${alice}`, { email: 'alice@example.test', metadata: { workosUserId: alice } }]
	]);
	const subscriptionMetadata: Record<string, Record<string, string>> = {
		[`sub_${shared}`]: { householdId: shared, workosUserId: alice }
	};
	/** How every subscription stands. The person's plan was not cancelled, unless a test says so. */
	const plan = {
		status: 'active',
		cancel_at_period_end: false,
		items: { data: [{ current_period_end: Date.parse('2099-01-01T00:00:00.000Z') / 1_000 }] }
	};
	const cards = new Set(['pm_card']);
	const identity = {
		deleteUser: async (userId: string) => {
			if (!users.delete(userId)) return;
			for (const set of members.values()) set.delete(userId);
			afterEffect('workos user');
		},
		listMemberIds: async (householdId: string) => [...(members.get(householdId) ?? [])],
		deleteOrganization: async (householdId: string) => {
			if (members.delete(householdId)) afterEffect('workos organization');
		},
		// No test here has an open invitation, so nothing asks WorkOS about one.
		referrals: {} as ReferralIdentity
	};
	const stripe = {
		customers: {
			search: async ({ query }: { query: string }) => ({
				data: [...customers]
					.filter(
						([, { metadata }]) =>
							query ===
							`metadata['workosUserId']:'${(metadata as Record<string, string>).workosUserId}'`
					)
					.map(([id]) => ({ id }))
			}),
			update: async (id: string, change: Record<string, unknown>) => {
				customers.set(id, { ...customers.get(id), ...change });
			},
			del: async (id: string) => {
				if (!customers.delete(id)) throw Object.assign(new Error('missing'), { statusCode: 404 });
				afterEffect('stripe customer');
			},
			listPaymentMethods: async () => ({ data: [...cards].map((id) => ({ id })) })
		},
		paymentMethods: { detach: async (id: string) => void cards.delete(id) },
		subscriptions: {
			list: async () => ({
				data: Object.entries(subscriptionMetadata).map(([id, metadata]) => ({
					id,
					metadata,
					...plan
				}))
			}),
			update: async (id: string, { metadata }: { metadata: Record<string, string> }) => {
				subscriptionMetadata[id] = { ...subscriptionMetadata[id], ...metadata };
				afterEffect('stripe subscription');
			}
		}
	} as unknown as Stripe;
	return { identity, stripe, members, users, customers, subscriptionMetadata, plan, cards };
};

const images = async () => (await miniflare.getR2Bucket('UGC')) as unknown as R2Bucket;

const maintain = async ({ identity, stripe }: ReturnType<typeof providers>) =>
	runScheduledMaintenance(database, identity, stripe, await images(), 'prod_maal');

const pullShared = (after: number) =>
	pullHouseholdSync(new D1HouseholdSyncRepository(database), shared, {
		protocolVersion: 1,
		deviceId,
		audience: { kind: 'household', id: shared },
		after,
		limit: 100
	});

const bootstrapShared = (readerUserId = bob) =>
	bootstrapHouseholdSync(
		new D1HouseholdSyncRepository(database),
		shared,
		{
			protocolVersion: 1,
			deviceId,
			audience: { kind: 'household', id: shared },
			manifest: [],
			afterEntityKey: null,
			limit: 100
		},
		readerUserId
	);

describe('purging a deleted account', () => {
	test('leaves the person in billing records only, and their household keeps its meals', async () => {
		const { meal } = await seedAlice();
		const cursor = (await pullShared(0)).throughSequence;
		await requestAccountDeletion(database, alice, requestedAt);
		const fakes = providers();

		const result = await maintain(fakes);

		expect(result).toMatchObject({ accountsPurged: 1, accountsFailed: 0, householdsPurged: 1 });
		expect(await tablesNaming(alice)).toEqual(['billing_trial_claims']);
		expect(fakes.users).toEqual(new Set([bob]));
		expect(fakes.customers.size).toBe(0);
		expect(JSON.stringify(fakes.subscriptionMetadata)).not.toContain(alice);
		// The household she had alone is gone, in D1 and in WorkOS.
		expect([...fakes.members.keys()]).toEqual([shared]);
		const after = await dump();
		expect(after.households).toMatchObject([{ household_id: shared, created_by_user_id: null }]);
		expect(fromPeople(after.foods)).toMatchObject([
			{ id: 'food_production', submitted_by_user_id: null }
		]);
		expect(after.household_invites).toMatchObject([{ id: 'invite', created_by_user_id: null }]);
		// Her link is gone. A place that Bob gave or took still counts for him, without naming her.
		expect(after.referral_links).toEqual([]);
		expect(after.referrals).toMatchObject([
			{ id: 'bob_invited_alice', inviter_user_id: bob, invited_user_id: null },
			{ id: 'alice_invited_bob', inviter_user_id: null, invited_user_id: bob }
		]);
		// Bob's agent signed in with her OAuth client, so it ends with that client.
		expect([after.mcp_oauth_clients, after.mcp_keys]).toEqual([[], []]);
		// Bob's device was up to date, and still reloads the household without her.
		await expect(pullShared(cursor)).rejects.toMatchObject({ _tag: 'SyncBootstrapRequired' });
		const { aggregates, memberUserIds } = await bootstrapShared();
		expect(memberUserIds).toEqual([bob]);
		expect(aggregates.map(({ entityKind }) => entityKind)).toEqual(['meal']);
		expect(aggregates[0]).toMatchObject({
			entityId: meal.id,
			aggregate: { title: 'Sunday soup', plannedCookUserId: null }
		});
	});

	test('deletes the person’s pictures, except one that a household still shows', async () => {
		await addHousehold(shared, [alice, bob]);
		const port = new D1RemoteDomainPort(database, MCP_TEST_DEVICE);
		const saveWithPicture = async (title: string) => {
			const bytes = new TextEncoder().encode(title).buffer;
			const picture = await newPictureId(alice, bytes);
			await storePicture(
				{ database, bucket: await images() },
				{ id: picture, ownerUserId: alice, contentType: 'image/webp', bytes, now: requestedAt }
			);
			const candidate = candidateFromToolRecipe({ title });
			const recipe = await port.writeUserRecipe({
				actorUserId: alice,
				aggregate: createRecipeAggregate({
					ownerUserId: alice,
					candidate: { ...candidate, imageUrl: pictureAddress(picture) }
				}),
				conflictGroups: allRecipeConflictGroups,
				operation: 'upsert'
			});
			return { picture, recipe };
		};
		await saveWithPicture('Private stew');
		const { picture, recipe } = await saveWithPicture('Sunday soup');
		await port.writeHouseholdMeal({
			actorUserId: alice,
			householdId: shared,
			aggregate: followRecipeAsMeal({ recipe, householdId: shared, date: '2099-01-01' }),
			conflictGroups: allMealConflictGroups,
			operation: 'upsert'
		});
		await requestAccountDeletion(database, alice, requestedAt);

		const result = await maintain(providers());

		expect(result).toMatchObject({ accountsPurged: 1, picturesDeleted: 1 });
		const { objects } = await (await images()).list();
		expect(objects.map(({ key }) => key)).toEqual([`pictures/${picture}`]);
		expect((await dump()).pictures).toMatchObject([{ id: picture, owner_user_id: null }]);
		expect(await tablesNaming(alice)).toEqual([]);
	});

	test('finishes after an interruption behind every write it makes', async () => {
		await seedAlice();
		await requestAccountDeletion(database, alice, requestedAt);
		const seen = new Set<string>();
		const interruptOnce = (step: string) => {
			if (seen.has(step)) return;
			seen.add(step);
			throw new Error(`interrupted after ${step}`);
		};
		const fakes = providers(interruptOnce);
		// The same D1, throwing once behind each different write after it committed.
		const interrupted = {
			prepare: (sql: string) => ({
				bind: (...binds: unknown[]) => {
					const statement = database.prepare(sql).bind(...binds);
					return {
						statement,
						label: `${sql} ${String(binds[0])}`,
						all: () => statement.all(),
						first: () => statement.first(),
						run: async () => {
							const result = await statement.run();
							if (result.meta.changes > 0) interruptOnce(`${sql} ${String(binds[0])}`);
							return result;
						}
					};
				}
			}),
			batch: async (statements: { statement: D1PreparedStatement; label: string }[]) => {
				const results = await database.batch(statements.map(({ statement }) => statement));
				interruptOnce(`batch ${statements[0]!.label}`);
				return results;
			}
		} as unknown as D1Database;
		const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);

		// The last write ends the purge, so the run it interrupts has nothing left to report.
		for (let runs = 0; runs < 100; runs += 1) {
			if (
				(await database.prepare('SELECT 1 FROM account_deletion_requests').all()).results.length ===
				0
			)
				break;
			await purgeDeletedAccounts({
				database: interrupted,
				stripe: fakes.stripe,
				identity: fakes.identity,
				now: afterDeadline
			}).catch(() => undefined);
		}
		error.mockRestore();

		expect(seen.size).toBeGreaterThan(20);
		// The household she had alone waits for the household purge, which runs right after this.
		const left = await tablesNaming(alice);
		expect(left.filter((name) => !BILLING_RECORDS.includes(name))).toEqual([]);
		expect((await dump()).household_deletion_requests).toMatchObject([
			{ household_id: solo, state: 'requested', requester_user_id: '' }
		]);
		const { aggregates } = await bootstrapShared();
		expect(aggregates).toMatchObject([{ aggregate: { title: 'Sunday soup' } }]);
	});

	test('keeps a food in review while someone else uses it, without the submitter', async () => {
		await addHousehold(shared, [alice, bob]);
		// An earlier version of Bob's recipe still shows on past meals, and an edit there copies it.
		await run(
			`INSERT INTO recipe_versions (id, owner_user_id, recipe_id, effective_at, recipe)
			 VALUES ('version', ?, 'recipe', ?, '{"ingredients":[{"foodId":"food_version","unitId":null}]}'),
			 ('deleted', ?, 'recipe', ?, NULL)`,
			bob,
			requestedAt,
			bob,
			requestedAt
		);
		for (const id of ['food_meal', 'food_recipe', 'food_unused', 'food_version']) {
			await addFood(id, alice, 'in_review');
			await addFoodName(`${id}_name`, id, alice);
		}
		await run(`INSERT INTO meals (id, household_id, title) VALUES ('meal', ?, 'Dinner')`, shared);
		await run(
			`INSERT INTO meal_ingredients (id, meal_id, line_index, original_text, source_food_label, food_id)
			 VALUES ('line', 'meal', 0, 'one', 'one', 'food_meal')`
		);
		await run(`INSERT INTO recipes (id, owner_user_id, title) VALUES ('recipe', ?, 'Stew')`, bob);
		await run(
			`INSERT INTO recipe_ingredients (id, recipe_id, line_index, original_text, source_food_label, food_id)
			 VALUES ('line', 'recipe', 0, 'one', 'one', 'food_recipe')`
		);
		await requestAccountDeletion(database, alice, requestedAt);

		await purgeDeletedAccounts({ database, ...providers(), now: afterDeadline });

		const { foods, food_aliases: names } = await dump();
		expect(fromPeople(foods)).toMatchObject([
			{ id: 'food_meal', submitted_by_user_id: null },
			{ id: 'food_recipe', submitted_by_user_id: null },
			{ id: 'food_version', submitted_by_user_id: null }
		]);
		expect(fromPeople(names)).toMatchObject([
			{ id: 'food_meal_name' },
			{ id: 'food_recipe_name' },
			{ id: 'food_version_name' }
		]);
		// Bob's new phone gets the foods of his own recipes too. Nobody else learns he uses them.
		const foodsFor = async (userId: string) =>
			(await bootstrapShared(userId)).aggregates.map(({ entityId }) => entityId).sort();
		expect(await foodsFor(bob)).toEqual([
			'food_meal',
			'food_meal_name',
			'food_recipe',
			'food_recipe_name',
			'food_version',
			'food_version_name'
		]);
		expect(await foodsFor('user_carol')).toEqual(['food_meal', 'food_meal_name']);
	});

	test('finishes when Stripe refuses to change a subscription that has ended', async () => {
		await addHousehold(shared, [alice, bob]);
		await addSubscription(shared, alice, { status: 'canceled' });
		await requestAccountDeletion(database, alice, requestedAt);
		const fakes = providers();
		const { subscriptions } = fakes.stripe;
		const list = subscriptions.list.bind(subscriptions);
		subscriptions.list = (async () => ({
			data: (await list()).data.map((row) => ({ ...row, status: 'canceled' }))
		})) as unknown as typeof subscriptions.list;
		subscriptions.update = async () => {
			throw Object.assign(
				new Error('A canceled subscription can only update its cancellation_details.'),
				{
					statusCode: 400
				}
			);
		};

		await expect(purgeDeletedAccounts({ database, ...fakes, now: afterDeadline })).resolves.toEqual(
			{ purged: 1, pending: 0, failed: 0 }
		);
		expect(fakes.customers.size).toBe(0);
	});

	test('ends a plan the person pays through a customer that someone else created', async () => {
		await addHousehold(shared, [alice, bob]);
		await addSubscription(shared, bob, { customer: `cus_${alice}`, cancelAtPeriodEnd: 1 });
		await requestAccountDeletion(database, bob, requestedAt);
		const fakes = providers();
		fakes.subscriptionMetadata[`sub_${shared}`] = { householdId: shared, workosUserId: bob };

		await purgeDeletedAccounts({ database, ...fakes, now: afterDeadline });

		expect(fakes.customers.size).toBe(0);
		expect(fakes.subscriptionMetadata[`sub_${shared}`]).not.toMatchObject({ workosUserId: bob });
		expect((await dump()).billing_subscriptions).toEqual([]);
	});

	test('lets a cancelled plan run out for the others, and deletes the customer after that', async () => {
		await addHousehold(shared, [alice, bob]);
		await addSubscription(shared, alice, { customer: 'cus_family', cancelAtPeriodEnd: 1 });
		await requestAccountDeletion(database, alice, requestedAt);
		const fakes = providers();
		const { customers, stripe, plan } = fakes;
		customers.clear();
		customers.set('cus_family', {
			email: 'alice@example.test',
			name: 'Alice',
			// Someone who paid before her made it, so searching Stripe for her doesn't find it.
			metadata: { householdId: shared, workosUserId: 'user_before' }
		});
		plan.cancel_at_period_end = true;
		const deleteDeparted = (now: string) =>
			deleteDepartedCustomers({ repository: new BillingRepository(database), stripe, now });

		// The first night, Stripe stops answering halfway.
		const { update } = stripe.customers;
		stripe.customers.update = async () => {
			throw new Error('unreachable');
		};
		const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
		expect(await maintain(fakes)).toMatchObject({ accountsFailed: 1 });
		error.mockRestore();
		stripe.customers.update = update;
		expect(await maintain(fakes)).toMatchObject({ accountsPurged: 1 });

		// Nothing names her any more, and the plan still runs for Bob.
		expect((await dump()).account_deletion_requests).toEqual([]);
		expect(customers.get('cus_family')).toMatchObject({
			email: '',
			name: '',
			metadata: { workosUserId: '' }
		});
		expect(fakes.cards.size).toBe(0);
		expect(fakes.subscriptionMetadata[`sub_${shared}`]).toEqual({
			householdId: shared,
			workosUserId: ''
		});
		expect(await tablesNaming(alice)).toEqual([]);
		expect((await dump()).billing_subscriptions).toMatchObject([
			{ household_id: shared, subscriber_user_id: null, status: 'active' }
		]);

		// The period is over, but Stripe hasn't ended the plan yet.
		await deleteDeparted('2099-01-01T00:00:00.000Z');
		expect(customers.size).toBe(1);
		plan.status = 'canceled';
		await deleteDeparted('2099-01-02T00:00:00.000Z');
		expect(customers.size).toBe(0);
	});

	test('leaves the plan of someone who now pays through the customer it created', async () => {
		await addHousehold(shared, [alice, bob]);
		await addSubscription(shared, bob, { customer: `cus_${alice}` });
		await requestAccountDeletion(database, alice, requestedAt);
		const fakes = providers();
		fakes.subscriptionMetadata[`sub_${shared}`] = { householdId: shared, workosUserId: bob };

		await purgeDeletedAccounts({ database, ...fakes, now: afterDeadline });

		expect(fakes.customers.get(`cus_${alice}`)).toEqual({
			email: '',
			name: '',
			metadata: { workosUserId: bob }
		});
		expect(fakes.subscriptionMetadata[`sub_${shared}`]).toEqual({
			householdId: shared,
			workosUserId: bob
		});
		expect((await dump()).billing_subscriptions).toMatchObject([{ subscriber_user_id: bob }]);
	});
});

const slotEvent = (body: unknown = {}): RequestEvent =>
	({
		params: { slot: 'a'.repeat(32) },
		platform: { env: { DB: database } },
		cookies: { get: () => 'sealed' },
		request: new Request('https://maal.test/', { method: 'POST', body: JSON.stringify(body) })
	}) as unknown as RequestEvent;

const post = () => POST(slotEvent() as Parameters<typeof POST>[0]);
const patch = () => PATCH(slotEvent() as Parameters<typeof PATCH>[0]);

describe('the 30 days before the purge', () => {
	test('stop sync, billing, and MCP at once, and a restore brings everything back', async () => {
		await seedAlice();
		const { key } = await new McpKeyRepository(database).create({
			ownerUserId: alice,
			label: 'Assistant',
			preset: null,
			grantMode: 'all',
			scopes: ['meals:read']
		});
		const before = await dump();
		const pull = () =>
			handleUserSyncRequest(
				slotEvent({
					protocolVersion: 1,
					deviceId,
					audience: { kind: 'user', id: alice },
					after: 0,
					limit: 10
				}),
				'pull'
			);

		const response = await post();
		expect(response.status).toBe(200);
		const deletion = (await response.json()) as { recoverableUntil: string };
		const days = (Date.parse(deletion.recoverableUntil) - Date.now()) / 86_400_000;
		expect(days).toBeCloseTo(30, 1);

		const denied = await pull();
		expect(denied.status).toBe(401);
		await expect(denied.json()).resolves.toMatchObject({
			error: { code: 'account_deletion_pending', recoverableUntil: deletion.recoverableUntil }
		});
		await expect(requireBillingActor(slotEvent(), shared)).rejects.toMatchObject({
			reason: 'account_deletion_pending'
		});
		await expect(
			authorizeMcpRequest({
				request: new Request('https://maal.test/mcp', {
					headers: { authorization: `Bearer ${key}` }
				}),
				environment: { DB: database } as Env,
				membershipProvider: { listActiveMemberships: async () => [] }
			})
		).rejects.toMatchObject({ code: 'account_deletion_pending' });
		const fakes = providers();
		await purgeDeletedAccounts({ database, ...fakes, now: new Date().toISOString() });

		expect((await patch()).status).toBe(200);

		const after = await dump();
		// Using the key records when, whatever the answer.
		const withoutLastUse = (tables: Record<string, unknown[]>) => ({
			...tables,
			mcp_keys: tables.mcp_keys!.map((row) => ({ ...(row as object), last_used_at: null }))
		});
		expect(withoutLastUse(after)).toEqual(withoutLastUse(before));
		await expect((await pull()).json()).resolves.toMatchObject({
			error: { code: 'no_active_household' }
		});
	});

	test('end remote access for someone whose plan is a personal grant', async () => {
		await addHousehold(solo, [alice]);
		const granted = [
			{
				membershipId: `membership_${solo}_${alice}`,
				householdId: solo,
				householdName: solo,
				roleSlug: 'admin',
				permissions: ['households:write', 'recipes:read', 'meals:read'] as const,
				billingGrant: 'personal' as const
			}
		];
		listActiveMemberships.mockResolvedValue(granted);
		const { key } = await new McpKeyRepository(database).create({
			ownerUserId: alice,
			label: 'Assistant',
			preset: null,
			grantMode: 'all',
			scopes: ['meals:read']
		});
		const sync = async () =>
			(
				await handleUserSyncRequest(
					slotEvent({
						protocolVersion: 1,
						deviceId,
						audience: { kind: 'user', id: alice },
						after: 0,
						limit: 10
					}),
					'pull'
				)
			).status;
		const mcp = () =>
			authorizeMcpRequest({
				request: new Request('https://maal.test/mcp', {
					headers: { authorization: `Bearer ${key}` }
				}),
				environment: { DB: database } as Env,
				membershipProvider: { listActiveMemberships: async () => granted }
			});
		const billing = () => requireBillingActor(slotEvent(), solo, null);
		try {
			expect(await sync()).toBe(200);
			await expect(mcp()).resolves.toMatchObject({ ownerUserId: alice });
			await expect(billing()).resolves.toMatchObject({ billingGrant: 'personal' });

			await requestAccountDeletion(database, alice, requestedAt);

			expect(await sync()).toBe(401);
			await expect(mcp()).rejects.toMatchObject({ code: 'account_deletion_pending' });
			await expect(billing()).rejects.toMatchObject({ reason: 'account_deletion_pending' });
		} finally {
			listActiveMemberships.mockResolvedValue([]);
		}
	});

	test('end for good at the deadline', async () => {
		await requestAccountDeletion(database, alice, requestedAt);

		const response = await patch();

		expect(response.status).toBe(409);
		expect((await dump()).account_deletion_requests).toEqual([
			{
				workos_user_id: alice,
				state: 'recoverable',
				requested_at: requestedAt,
				recoverable_until: recoverableUntil
			}
		]);
	});

	test.each([
		[
			'someone who pays for a household',
			() => addSubscription(shared, alice),
			{ reason: 'billing_owner_required', households: [shared] }
		],
		[
			'the only admin of other people',
			() =>
				run(`UPDATE household_memberships SET role_slug = 'member' WHERE workos_user_id = ?`, bob),
			{ reason: 'last_admin', households: [shared] }
		],
		[
			'an admin whose only fellow admin is also leaving',
			async () => {
				await run('INSERT INTO users (workos_user_id) VALUES (?)', 'user_carol');
				await addMember(shared, 'user_carol', 'member');
				await requestAccountDeletion(database, bob, requestedAt);
			},
			{ reason: 'last_admin', households: [shared] }
		],
		[
			'the only admin of a member who can still restore their own account',
			async () => {
				await run(
					`UPDATE household_memberships SET role_slug = 'member' WHERE workos_user_id = ?`,
					bob
				);
				await requestAccountDeletion(database, bob, requestedAt);
			},
			{ reason: 'last_admin', households: [shared] }
		]
	])('do not start for %s', async (_who, arrange, error) => {
		await addHousehold(shared, [alice, bob]);
		await arrange();

		const response = await post();

		expect(response.status).toBe(409);
		await expect(response.json()).resolves.toMatchObject({ error });
	});

	test('start for only one of two admins who ask at the same moment', async () => {
		await addHousehold(shared, [alice, bob]);
		await run('INSERT INTO users (workos_user_id) VALUES (?)', 'user_carol');
		await addMember(shared, 'user_carol', 'member');

		await Promise.allSettled(
			[alice, bob].map((userId) => requestAccountDeletion(database, userId, requestedAt))
		);

		expect((await dump()).account_deletion_requests!.length).toBeLessThan(2);
	});

	test('start for someone who never paid or synced, and end in a purge', async () => {
		expect((await post()).status).toBe(200);
		const fakes = providers();
		fakes.members.clear();
		fakes.customers.clear();

		await expect(
			purgeDeletedAccounts({ database, ...fakes, now: '2099-01-01T00:00:00.000Z' })
		).resolves.toEqual({ purged: 1, pending: 0, failed: 0 });
		expect(fakes.users.has(alice)).toBe(false);
		expect(await tablesNaming(alice)).toEqual([]);
	});
});

describe('withdrawing from a plan someone pays for', () => {
	const paidAt = Math.floor(Date.now() / 1_000) - 5 * 86_400;
	const withdrawnFrom = () => {
		const subscription = {
			id: `sub_${shared}`,
			status: 'active',
			customer: `cus_${alice}`,
			metadata: { householdId: shared, workosUserId: alice },
			cancel_at_period_end: true,
			items: { data: [{ price: { id: 'price_maal' }, current_period_end: paidAt + 30 * 86_400 }] }
		};
		const refund = vi.fn(async () => ({}));
		stripeClient.current = {
			subscriptions: {
				retrieve: async () => ({ ...subscription }),
				cancel: async () => Object.assign(subscription, { status: 'canceled' })
			},
			invoices: {
				list: async () => ({
					data: [
						{
							id: 'in_alice',
							amount_paid: 300,
							currency: 'eur',
							created: paidAt,
							status_transitions: { paid_at: paidAt },
							lines: { data: [] }
						}
					]
				})
			},
			invoicePayments: { list: async () => ({ data: [{ payment: { payment_intent: 'pi' } }] }) },
			refunds: { create: refund }
		};
		return refund;
	};
	const withdraw = () =>
		withdrawal.POST(slotEvent({ householdId: shared }) as Parameters<typeof withdrawal.POST>[0]);
	const outOfReach = async () =>
		(await withdrawal.GET(slotEvent() as Parameters<typeof withdrawal.GET>[0])).json();
	/** What a device hears when someone signs in. Without it, the settings never ask for a plan. */
	const hearsOfPlan = async () => {
		const event = slotEvent() as Parameters<typeof session.GET>[0];
		const signedIn = authSlotCookieName('a'.repeat(32) as AuthSlotId);
		event.cookies.get = (name) => (name === signedIn ? 'sealed' : undefined);
		const answer = (await (await session.GET(event)).json()) as { paysForPlan?: true };
		return answer.paysForPlan ?? false;
	};

	test.each([
		{
			who: 'as a member who manages nothing',
			change: `UPDATE household_memberships
			         SET role_slug = 'member', permissions = '["meals:read","meals:write"]'
			         WHERE workos_user_id = ?`
		},
		{
			who: 'after leaving the household',
			change: `UPDATE household_memberships SET status = 'revoked' WHERE workos_user_id = ?`
		},
		{
			who: 'while their account is being deleted',
			change: `INSERT INTO account_deletion_requests
			         (workos_user_id, state, requested_at, recoverable_until)
			         VALUES (?, 'recoverable', '2099-01-01T00:00:00.000Z', '2099-01-31T00:00:00.000Z')`
		}
	])('works $who, and is then in the settings', async ({ change }) => {
		await addHousehold(shared, [bob, alice]);
		await addSubscription(shared, alice, { cancelAtPeriodEnd: 1 });
		// A manager has the button on the plan page.
		expect(await outOfReach()).toEqual({ plans: [] });
		await run(change, alice);
		const refund = withdrawnFrom();

		expect(await outOfReach()).toEqual({
			plans: [{ householdId: shared, householdName: shared, stripeStatus: 'active' }]
		});
		expect(await hearsOfPlan()).toBe(true);
		const response = await withdraw();

		expect(response.status).toBe(200);
		expect(await response.json()).toMatchObject({ refund: { amountMinor: 300, currency: 'eur' } });
		expect(refund).toHaveBeenCalledOnce();
		expect(await outOfReach()).toEqual({ plans: [] });
		expect(await hearsOfPlan()).toBe(false);
	});

	test('is refused to everyone else, also to another manager', async () => {
		await addHousehold(shared, [alice, bob]);
		await addSubscription(shared, bob);
		const refund = withdrawnFrom();

		expect((await withdraw()).status).toBe(409);
		expect(await outOfReach()).toEqual({ plans: [] });
		expect(refund).not.toHaveBeenCalled();
	});
});
