/**
 * Someone who is removed from a household outside Maal, for example in the WorkOS dashboard, stops
 * sharing with it at the next push or change by an agent (spec §4.3). WorkOS is the only fake.
 */
import type { Miniflare } from 'miniflare';
import { uuidv7 } from 'uuidv7';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import type { RecipeAggregate } from '$lib/domain/recipes/schema.js';
import { recipeVersion } from '$lib/domain/recipes/versions.js';
import {
	D1RemoteDomainPort,
	allMealConflictGroups,
	createRecipeAggregate,
	followRecipeAsMeal
} from '$lib/server/domain/remote-port.js';
import type { LiveWorkOSMembership } from '$lib/server/auth-slots/index.js';
import { candidateFromToolRecipe } from '$lib/server/mcp/builders.js';

import {
	MCP_TEST_DEVICE,
	MCP_TEST_HOUSEHOLD,
	MCP_TEST_PERMISSIONS,
	MCP_TEST_USER,
	createMcpTestDatabase,
	seedMcpHousehold
} from './mcp-test-helpers.js';

const listActiveMemberships = vi.hoisted(() => vi.fn());

vi.mock('$lib/server/auth-slots/index.js', async (importOriginal) => ({
	...(await importOriginal<typeof import('$lib/server/auth-slots/index.js')>()),
	authSlotAdapterFor: () => ({
		authenticate: async () => ({ authenticated: true, user: { id: 'user_alice' } }),
		listActiveMemberships
	})
}));
vi.mock('$lib/server/observability/report-error.js', () => ({ reportError: vi.fn() }));

const { handleUserSyncRequest } = await import('$lib/server/sync/http.js');
const { MAAL_API_SCOPES, McpKeyRepository, handleMcpPost } =
	await import('$lib/server/mcp/index.js');

const CABIN = 'org_cabin';
let miniflare: Miniflare;
let database: D1Database;

beforeEach(async () => {
	({ miniflare, database } = await createMcpTestDatabase());
	await seedMcpHousehold(database);
	await seedMcpHousehold(database, { householdId: CABIN });
	await database
		.prepare("UPDATE billing_subscriptions SET current_period_end = '2099-01-01T00:00:00.000Z'")
		.run();
});

afterEach(async () => {
	await miniflare.dispose();
});

const listed = (householdId: string): LiveWorkOSMembership => ({
	membershipId: `membership_${householdId}`,
	householdId,
	householdName: householdId,
	roleSlug: 'admin',
	permissions: MCP_TEST_PERMISSIONS
});

/** Pushes an edit as a device does: as a new version of the recipe. */
const pushEdit = async (recipe: RecipeAggregate, title: string): Promise<number> => {
	const occurredAt = new Date().toISOString() as `${string}Z`;
	const mutationId = uuidv7();
	const aggregate = {
		...recipeVersion({
			id: uuidv7(),
			recipeId: recipe.id,
			ownerUserId: MCP_TEST_USER,
			effectiveAt: occurredAt,
			recipe: { ...recipe, title }
		}),
		conflictClocks: { row: { occurredAt, originDeviceId: MCP_TEST_DEVICE, mutationId } }
	};
	const response = await handleUserSyncRequest(
		{
			cookies: { get: () => 'sealed' } as never,
			params: { slot: 'a'.repeat(32) },
			platform: { env: { DB: database } } as never,
			request: new Request('https://maal.test/sync', {
				method: 'POST',
				body: JSON.stringify({
					protocolVersion: 1,
					deviceId: MCP_TEST_DEVICE,
					audience: { kind: 'user', id: MCP_TEST_USER },
					baseCursor: null,
					mutations: [
						{
							schemaVersion: 1,
							mutationId,
							originDeviceId: MCP_TEST_DEVICE,
							entityKind: 'recipeVersion',
							entityId: aggregate.id,
							conflictGroups: ['row'],
							operation: 'upsert',
							occurredAt,
							aggregate
						}
					]
				})
			})
		},
		'push'
	);
	return response.status;
};

/** Changes the recipe's title as an agent does. */
const editThroughAgent = async (key: string, recipe: RecipeAggregate, title: string) => {
	const response = await handleMcpPost({
		request: new Request('https://maal.test/mcp', {
			method: 'POST',
			headers: {
				host: 'maal.test',
				authorization: `Bearer ${key}`,
				'content-type': 'application/json',
				accept: 'application/json, text/event-stream',
				'mcp-protocol-version': '2025-06-18'
			},
			body: JSON.stringify({
				jsonrpc: '2.0',
				id: 1,
				method: 'tools/call',
				params: {
					name: 'update_user_recipe',
					arguments: { recipeId: recipe.id, patch: { title } }
				}
			})
		}),
		environment: { DB: database } as Env,
		limiter: { limit: async () => ({ success: true }) },
		administration: {} as never
	});
	// The answer is a stream, so the change is done once all of it arrived.
	await response.text();
	return response.status;
};

const householdsThatGot = async (title: string) =>
	(
		await database
			.prepare(
				`SELECT DISTINCT audience_id FROM sync_changes WHERE audience_kind = 'household'
				 AND entity_kind = 'recipeVersion' AND instr(payload, ?) > 0 ORDER BY audience_id`
			)
			.bind(title)
			.all<{ audience_id: string }>()
	).results.map(({ audience_id }) => audience_id);

const activeHouseholds = async () =>
	(
		await database
			.prepare(
				`SELECT household_id FROM household_memberships WHERE status = 'active' ORDER BY household_id`
			)
			.all<{ household_id: string }>()
	).results.map(({ household_id }) => household_id);

/** A recipe that a meal in each of the person's two households follows. */
const recipeInBothHouseholds = async (): Promise<RecipeAggregate> => {
	const port = new D1RemoteDomainPort(database, MCP_TEST_DEVICE);
	const recipe = createRecipeAggregate({
		ownerUserId: MCP_TEST_USER,
		candidate: candidateFromToolRecipe({
			title: 'Sunday soup',
			ingredients: ['1 onion'],
			instructions: ['Simmer.']
		})
	});
	await port.writeUserRecipe({
		actorUserId: MCP_TEST_USER,
		aggregate: recipe,
		conflictGroups: ['header'],
		operation: 'upsert'
	});
	for (const householdId of [MCP_TEST_HOUSEHOLD, CABIN]) {
		await port.writeHouseholdMeal({
			householdId,
			actorUserId: MCP_TEST_USER,
			aggregate: followRecipeAsMeal({ recipe, householdId, date: '2099-01-01' }),
			conflictGroups: [...allMealConflictGroups].filter((group) => group !== 'deletion'),
			operation: 'upsert'
		});
	}
	return recipe;
};

test('someone WorkOS no longer lists in a household stops sharing with it, but an outage ends nothing', async () => {
	const recipe = await recipeInBothHouseholds();

	listActiveMemberships.mockRejectedValueOnce(new Error('WorkOS is down.'));
	expect(await pushEdit(recipe, 'Never stored')).toBe(503);
	expect(await activeHouseholds()).toEqual([CABIN, MCP_TEST_HOUSEHOLD]);

	listActiveMemberships.mockResolvedValue([listed(CABIN)]);
	expect(await pushEdit(recipe, 'After the removal')).toBe(200);

	expect(await householdsThatGot('After the removal')).toEqual([CABIN]);
	expect(await activeHouseholds()).toEqual([CABIN]);
});

test('their agent stops sharing with that household too, and an outage ends nothing', async () => {
	const recipe = await recipeInBothHouseholds();
	const { key } = await new McpKeyRepository(database).create({
		ownerUserId: MCP_TEST_USER,
		label: 'Kitchen agent',
		preset: 'full_access',
		grantMode: 'all',
		scopes: MAAL_API_SCOPES
	});

	listActiveMemberships.mockRejectedValueOnce(new Error('WorkOS is down.'));
	expect(await editThroughAgent(key, recipe, 'Never stored')).toBe(503);
	expect(await activeHouseholds()).toEqual([CABIN, MCP_TEST_HOUSEHOLD]);

	listActiveMemberships.mockResolvedValue([listed(CABIN)]);
	expect(await editThroughAgent(key, recipe, 'After the removal')).toBe(200);

	expect(await householdsThatGot('After the removal')).toEqual([CABIN]);
	expect(await activeHouseholds()).toEqual([CABIN]);
});
