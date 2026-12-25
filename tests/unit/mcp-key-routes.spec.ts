import type { Miniflare } from 'miniflare';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { MCP_TEST_NOW, createMcpTestDatabase, seedMcpHousehold } from './mcp-test-helpers.js';

const authenticateSyncSlot = vi.hoisted(() =>
	vi.fn(async () => ({
		authSlotId: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
		workosUserId: 'user_alice',
		activeOrganizationIds: ['org_family'],
		activeMemberships: [
			{
				membershipId: 'membership_org_family',
				householdId: 'org_family',
				householdName: 'Family',
				roleSlug: 'admin',
				permissions: [
					'households:write',
					'recipes:read',
					'recipes:write',
					'meals:read',
					'meals:write'
				]
			}
		]
	}))
);

vi.mock('$lib/server/sync/auth.js', () => ({ authenticateSyncSlot }));

const { GET, POST, PUT, DELETE } =
	await import('../../src/routes/api/auth-slots/[slot]/mcp-keys/+server.js');

let miniflare: Miniflare;
let database: D1Database;

const routeEvent = (method: string, body?: unknown) =>
	({
		request: new Request('https://maal.test/api/auth-slots/slot/mcp-keys', {
			method,
			...(body === undefined
				? {}
				: { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
		}),
		platform: { env: { DB: database } },
		params: { slot: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' },
		cookies: { get: () => 'sealed' }
	}) as never;

beforeEach(async () => {
	// Paid eligibility and key expiry must not depend on when CI runs.
	vi.useFakeTimers({ toFake: ['Date'] });
	vi.setSystemTime(new Date(MCP_TEST_NOW));
	({ miniflare, database } = await createMcpTestDatabase());
	await seedMcpHousehold(database);
});

afterEach(async () => {
	await miniflare.dispose();
	vi.useRealTimers();
});

describe('MCP key management routes', () => {
	test('gates create and reroll on current paid service but leaves list and revoke available', async () => {
		const createdResponse = await POST(
			routeEvent('POST', {
				label: 'Kitchen assistant',
				preset: 'read_only_planner',
				grantMode: 'all',
				scopes: ['households:read', 'recipes:read', 'meals:read'],
				expiresAt: '2026-08-23T12:00:00.000Z'
			})
		);
		expect(createdResponse.status).toBe(201);
		const created = (await createdResponse.json()) as { record: { id: string } };

		await database.prepare("UPDATE billing_subscriptions SET status = 'canceled'").run();
		expect(
			(
				await POST(
					routeEvent('POST', {
						label: 'Blocked assistant',
						grantMode: 'all',
						scopes: ['households:read']
					})
				)
			).status
		).toBe(403);
		expect((await PUT(routeEvent('PUT', { keyId: created.record.id }))).status).toBe(403);
		expect((await GET(routeEvent('GET'))).status).toBe(200);
		expect((await DELETE(routeEvent('DELETE', { keyId: created.record.id }))).status).toBe(200);
	});

	test('names what is wrong with a request, for the settings to explain', async () => {
		const key = { label: 'Kitchen assistant', scopes: ['households:read'] };
		const selected = { ...key, grantMode: 'selected' };
		const households = ['org_family'];
		const refusals: [Response, number, string][] = [
			[await POST(routeEvent('POST', selected)), 400, 'household_required'],
			[
				await POST(routeEvent('POST', { ...selected, selectedHouseholdIds: ['org_other'] })),
				403,
				'household_forbidden'
			],
			[
				await POST(
					routeEvent('POST', { ...key, grantMode: 'all', selectedHouseholdIds: households })
				),
				400,
				'all_grant_cannot_select_households'
			],
			[
				await POST(routeEvent('POST', { ...key, grantMode: 'all', expiresAt: 'tomorrow' })),
				400,
				'invalid_expiry'
			],
			[await PUT(routeEvent('PUT', { keyId: 'unknown' })), 404, 'not_found'],
			[await DELETE(routeEvent('DELETE', { keyId: 'unknown' })), 404, 'not_found']
		];
		for (const [response, status, error] of refusals) {
			expect(response.status).toBe(status);
			await expect(response.json()).resolves.toEqual({ error });
		}
	});
});
