/**
 * The clean-up of the staging proof runs against a database that real people use too, so it must
 * reach every row the proof makes and no other one.
 */
import type { Miniflare } from 'miniflare';
import { afterAll, beforeAll, expect, test } from 'vitest';

import {
	TABLES_WITHOUT_FIXTURES,
	countFixtureRowsSql,
	deleteFixtureRowsSql,
	fixtureRows,
	proofClientName
} from '../../scripts/lib/staging-fixture-rows.mjs';

import { createMcpTestDatabase } from './mcp-test-helpers.js';

const NOW = '2026-12-27T12:00:00.000Z';
let miniflare: Miniflare;
let database: D1Database;

beforeAll(async () => {
	({ miniflare, database } = await createMcpTestDatabase());
});

afterAll(() => miniflare.dispose());

const fixturesOf = (name: string) => ({
	nonce: `nonce-${name}`,
	userIds: [`user_${name}`],
	householdIds: [`org_${name}`],
	customerIds: [`cus_${name}`],
	subscriptionIds: [`sub_${name}`],
	stripeEventIds: [`evt_${name}`],
	connectRequestIds: [`request_${name}`],
	pictureIds: [`picture_${name}`]
});

const run = async (sql: string) => {
	await database.batch(sql.split('; ').map((statement) => database.prepare(statement)));
};

const count = async (fixtures: object): Promise<number> =>
	(await database.prepare(countFixtureRowsSql(fixtures)).first<{ count: number }>())!.count;

/** Rows in the tables that are easy to forget, because nothing deletes them with the person. */
const seed = async (name: string) => {
	const insert = (table: string, row: Record<string, string>) =>
		database
			.prepare(
				`INSERT INTO ${table} (${Object.keys(row).join(', ')})
				 VALUES (${Object.keys(row)
						.map(() => '?')
						.join(', ')})`
			)
			.bind(...Object.values(row));
	const user = `user_${name}`;
	const household = `org_${name}`;
	const foodRow = { source: 'community', status: 'in_review', created_at: NOW, updated_at: NOW };
	await database.batch([
		insert('users', { workos_user_id: user }),
		insert('households', { household_id: household, created_by_user_id: user }),
		insert('account_deletion_requests', {
			workos_user_id: user,
			state: 'recoverable',
			requested_at: NOW,
			recoverable_until: NOW
		}),
		insert('mcp_oauth_clients', {
			id: `client_${name}`,
			name: proofClientName(`nonce-${name}`),
			redirect_uris: '[]'
		}),
		insert('mcp_oauth_answers', { request_id: `request_${name}`, answered_at: NOW }),
		insert('mcp_keys', {
			id: `key_${name}`,
			owner_user_id: user,
			key_hash: `hash_${name}`,
			label: 'Agent',
			grant_mode: 'selected',
			scopes: '[]',
			oauth_client_id: `client_${name}`
		}),
		insert('mcp_oauth_tokens', {
			token_hash: `token_${name}`,
			connection_id: `key_${name}`,
			kind: 'refresh',
			resource: 'https://maal.test/mcp',
			expires_at: NOW
		}),
		insert('pictures', { id: `picture_${name}`, owner_user_id: user, uploaded_at: NOW }),
		insert('household_pictures', {
			household_id: household,
			picture_id: `picture_${name}`,
			owner_user_id: user
		}),
		insert('foods', { ...foodRow, id: `review_${name}`, submitted_by_user_id: user }),
		insert('foods', { ...foodRow, id: `household_${name}`, household_id: household }),
		insert('stripe_events', {
			stripe_event_id: `evt_other_${name}`,
			stripe_subscription_id: `sub_${name}`,
			type: 'invoice.paid',
			state: 'processed',
			received_at: NOW
		})
	]);
};

test('every table is cleaned up, goes with its parent, or holds nothing of the proof', async () => {
	const { results: tables } = await database
		.prepare(
			`SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%'
			 AND name NOT LIKE '_cf_%' AND name <> 'd1_migrations'`
		)
		.all<{ name: string }>();
	const reached = new Set(fixtureRows({}).map(([table]) => table));
	for (let size = -1; size !== reached.size;) {
		size = reached.size;
		for (const { name } of tables) {
			const { results: parents } = await database
				.prepare(`SELECT "table" AS parent, on_delete FROM pragma_foreign_key_list(?)`)
				.bind(name)
				.all<{ parent: string; on_delete: string }>();
			if (parents.some((key) => key.on_delete === 'CASCADE' && reached.has(key.parent))) {
				reached.add(name);
			}
		}
	}
	expect(
		tables.map(({ name }) => name).filter((name) => !reached.has(name)),
		'Add the new table to scripts/lib/staging-fixture-rows.mjs.'
	).toEqual(TABLES_WITHOUT_FIXTURES);
});

test('clean-up deletes what the run made and nothing of anyone else', async () => {
	await seed('proof');
	await seed('mia');
	const mine = await count(fixturesOf('mia'));
	const catalog = await database.prepare('SELECT COUNT(*) AS n FROM foods').first('n');
	expect(await count(fixturesOf('proof'))).toBe(mine);
	expect(mine).toBeGreaterThan(10);

	await run(deleteFixtureRowsSql(fixturesOf('proof')));
	expect(await count(fixturesOf('proof'))).toBe(0);
	expect(await count(fixturesOf('mia'))).toBe(mine);
	expect(await database.prepare('SELECT COUNT(*) AS n FROM foods').first('n')).toBe(
		Number(catalog) - 2
	);
	expect(await database.prepare('SELECT token_hash FROM mcp_oauth_tokens').all()).toMatchObject({
		results: [{ token_hash: 'token_mia' }]
	});

	// A run that stopped before it made anything has no IDs, and that must not mean "everything".
	await run(deleteFixtureRowsSql({ userIds: [], householdIds: [] }));
	expect(await count(fixturesOf('mia'))).toBe(mine);
});
