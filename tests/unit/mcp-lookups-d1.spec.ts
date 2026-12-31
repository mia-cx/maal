/**
 * What an assistant can look up over the MCP endpoint, and what it never gets to see. Everything is
 * real, down to D1, except WorkOS.
 */
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import type { Miniflare } from 'miniflare';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';

import {
	D1RemoteDomainPort,
	allMealConflictGroups,
	createRecipeAggregate
} from '$lib/server/domain/remote-port.js';
import { candidateFromToolRecipe, planRecipeCopy } from '$lib/server/mcp/builders.js';
import {
	MAAL_API_SCOPES,
	McpKeyRepository,
	handleMcpPost,
	type MaalApiScope
} from '$lib/server/mcp/index.js';

import {
	MCP_TEST_DEVICE,
	MCP_TEST_HOUSEHOLD,
	MCP_TEST_PERMISSIONS,
	MCP_TEST_USER,
	createMcpTestDatabase,
	mcpTestIdentity,
	seedMcpHousehold,
	seedMcpMember,
	testMembershipId,
	type McpTestMember
} from './mcp-test-helpers.js';

const CABIN = 'org_cabin';
/** Has the length of a real WorkOS ID, which counts for how long an answer is. */
const SAM = 'user_01J5XK3M8Q2R7T9V4W6Y0Z1A2B';
const NAMELESS = 'user_nameless';
const CABIN_FRIEND = 'user_friend';

const FAMILY: readonly McpTestMember[] = [
	{
		householdId: MCP_TEST_HOUSEHOLD,
		userId: MCP_TEST_USER,
		displayName: 'Alice de Vries',
		roleSlug: 'admin'
	},
	{ householdId: MCP_TEST_HOUSEHOLD, userId: SAM, displayName: 'Sam Jansen', roleSlug: 'member' },
	{
		householdId: MCP_TEST_HOUSEHOLD,
		userId: NAMELESS,
		displayName: `${NAMELESS}@example.test`,
		roleSlug: 'child'
	}
];
const CABIN_MEMBERS: readonly McpTestMember[] = [
	{ householdId: CABIN, userId: MCP_TEST_USER, displayName: 'Alice de Vries', roleSlug: 'admin' },
	{ householdId: CABIN, userId: CABIN_FRIEND, displayName: 'Robin Cabin', roleSlug: 'member' }
];

let miniflare: Miniflare;
let database: D1Database;
/** Who WorkOS says is in each household. */
let members: readonly McpTestMember[];
/** What people may do in the cabin. */
let cabinPermissions: readonly (typeof MCP_TEST_PERMISSIONS)[number][];

beforeEach(async () => {
	({ miniflare, database } = await createMcpTestDatabase());
	members = [...FAMILY, ...CABIN_MEMBERS];
	cabinPermissions = MCP_TEST_PERMISSIONS;
	await seedMcpHousehold(database);
	await seedMcpHousehold(database, { householdId: CABIN });
	for (const member of members.filter(({ userId }) => userId !== MCP_TEST_USER)) {
		await seedMcpMember(database, member);
	}
	await database
		.prepare("UPDATE billing_subscriptions SET current_period_end = '2099-01-01T00:00:00.000Z'")
		.run();
});

afterEach(async () => {
	await miniflare.dispose();
});

const createKey = async (
	options: {
		ownerUserId?: string;
		households?: readonly string[];
		without?: MaalApiScope;
	} = {}
): Promise<string> => {
	const { key } = await new McpKeyRepository(database).create({
		ownerUserId: options.ownerUserId ?? MCP_TEST_USER,
		label: 'Kitchen assistant',
		preset: null,
		scopes: MAAL_API_SCOPES.filter((scope) => scope !== options.without),
		now: new Date().toISOString(),
		...(options.households
			? { grantMode: 'selected', selectedHouseholdIds: options.households }
			: { grantMode: 'all' })
	});
	return key;
};

const post = (key: string, request: Request): Promise<Response> => {
	const headers = new Headers(request.headers);
	headers.set('host', new URL(request.url).host);
	headers.set('authorization', `Bearer ${key}`);
	return handleMcpPost({
		request: new Request(request, { headers }),
		environment: {
			DB: database,
			RECIPE_URL_RATE_LIMIT: { limit: async () => ({ success: true }) }
		} as unknown as Env,
		membershipProvider: {
			listActiveMemberships: async (userId) =>
				members
					.filter((member) => member.userId === userId)
					.map((member) => ({
						membershipId: testMembershipId(member),
						householdId: member.householdId,
						householdName: member.householdId === CABIN ? 'Cabin' : 'Family',
						roleSlug: member.roleSlug,
						permissions: member.householdId === CABIN ? cabinPermissions : MCP_TEST_PERMISSIONS
					}))
		},
		identity: mcpTestIdentity(() => members)
	});
};

interface Answer {
	readonly isError: boolean;
	readonly text: string;
	// Tests read answers the way an assistant does, without a type.
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
	readonly value: any;
}

const callTool = async (
	key: string,
	name: string,
	args: Record<string, unknown> = {}
): Promise<Answer> => {
	const client = new Client({ name: 'assistant', version: '1' });
	await client.connect(
		new StreamableHTTPClientTransport(new URL('https://maal.test/mcp'), {
			fetch: (input, init) => post(key, new Request(input, init))
		})
	);
	const result = await client.callTool({ name, arguments: args });
	await client.close();
	const [content] = result.content as { text: string }[];
	return {
		isError: result.isError === true,
		text: content!.text,
		value: JSON.parse(content!.text)
	};
};

/** Adds a food that people named themselves: one a household keeps, or one someone has in review. */
const addFood = async (
	name: string,
	owner: { householdId: string } | { submittedBy: string }
): Promise<string> => {
	const foodId = crypto.randomUUID();
	const [column, value] =
		'householdId' in owner
			? ['household_id', owner.householdId]
			: ['submitted_by_user_id', owner.submittedBy];
	await database.batch([
		database
			.prepare(
				`INSERT INTO foods (id, status, source, ${column}) VALUES (?, 'in_review', 'community', ?)`
			)
			.bind(foodId, value),
		database
			.prepare(
				`INSERT INTO food_aliases (id, food_id, alias, locale, status, source, ${column})
				 VALUES (?, ?, ?, 'en-US', 'in_review', 'community', ?)`
			)
			.bind(crypto.randomUUID(), foodId, name, value)
	]);
	return foodId;
};

const foodIds = async (key: string, query: string, args: Record<string, unknown> = {}) =>
	(await callTool(key, 'search_foods', { query, ...args })).value.foods.map(
		({ foodId }: { foodId: string }) => foodId
	);

describe('an assistant that only knows names', () => {
	test('plans a cook for a meal and sets a food preference', async () => {
		const key = await createKey({ households: [MCP_TEST_HOUSEHOLD] });

		const [household] = (await callTool(key, 'list_user_households')).value.households;
		const sam = household.members.find(({ name }: { name: string }) => name?.startsWith('Sam'));
		await callTool(key, 'create_household_meal', {
			customMeal: { title: 'Friday soup' },
			date: '2026-09-04',
			plannedCookUserId: sam.userId
		});
		const plan = await callTool(key, 'list_household_plan', {
			startDate: '2026-09-04',
			endDate: '2026-09-04'
		});
		expect(plan.value.meals).toEqual([
			expect.objectContaining({ title: 'Friday soup', plannedCookUserId: SAM })
		]);

		const [food] = (await callTool(key, 'search_foods', { query: 'eggplant' })).value.foods;
		const set = await callTool(key, 'set_food_preference', {
			foodId: food.foodId,
			preference: 'dislike'
		});
		expect(set.isError).toBe(false);
		expect((await callTool(key, 'get_food_profile')).value.profile.userFoodPreferences).toEqual([
			expect.objectContaining({ foodId: 'aubergine', preference: 'dislike' })
		]);
	});

	test('finds a food by its name in each of the 10 languages', async () => {
		const key = await createKey();
		const onion = {
			en: 'onion',
			nl: 'uien',
			de: 'Zwiebel',
			sv: 'lök',
			da: 'løg',
			no: 'løk',
			es: 'cebolla',
			fr: 'oignon',
			it: 'cipolla',
			pt: 'cebola'
		};
		const found = await Promise.all(
			Object.values(onion).map(async (query) => (await foodIds(key, query))[0])
		);
		expect(found).toEqual(Object.keys(onion).map(() => 'onion'));
	});

	test('sees the name the household chose for a food, whatever word found it', async () => {
		const key = await createKey();
		const nameOfOnion = async () =>
			(await callTool(key, 'search_foods', { query: 'Zwiebel', householdId: CABIN })).value.foods[0]
				.name;
		await database.prepare("UPDATE households SET locale = 'nl-NL'").run();
		expect(await nameOfOnion()).toBe('ui');

		await database.prepare("UPDATE households SET locale = 'en-US'").run();
		expect(await nameOfOnion()).toBe('onion');

		await database
			.prepare(
				`INSERT INTO household_food_display_overrides
				 (id, household_id, food_id, locale, preferred_food_alias_id)
				 SELECT ?, ?, food_id, 'en-US', id FROM food_aliases WHERE alias = 'cipolla'`
			)
			.bind(crypto.randomUUID(), CABIN)
			.run();
		expect(await nameOfOnion()).toBe('cipolla');
	});
});

describe('lists', () => {
	/**
	 * No tokenizer counts for every assistant, so this counts two characters as one token. For this
	 * answer, which is mostly IDs, OpenAI's o200k tokenizer needs fewer.
	 */
	const tokensAtMost = (answer: string): number => Math.ceil(answer.length / 2);

	test('a month with 60 meals fits in 10,000 tokens, and get_household_meal has the rest', async () => {
		const port = new D1RemoteDomainPort(database, MCP_TEST_DEVICE);
		const recipe = createRecipeAggregate({
			ownerUserId: MCP_TEST_USER,
			candidate: candidateFromToolRecipe({
				title: 'Spaghetti with roasted tomatoes and basil',
				description: 'A long story about where this dish comes from. '.repeat(10),
				imageUrl: 'https://recipes.example/pictures/spaghetti.jpg',
				ingredients: Array.from({ length: 12 }, (_, index) => `${index + 1} tomatoes, chopped`),
				instructions: Array.from({ length: 8 }, () => 'Stir until everything is soft.')
			})
		});
		for (let index = 0; index < 60; index += 1) {
			await port.writeHouseholdMeal({
				actorUserId: MCP_TEST_USER,
				householdId: MCP_TEST_HOUSEHOLD,
				aggregate: planRecipeCopy(recipe, {
					householdId: MCP_TEST_HOUSEHOLD,
					date: `2026-09-${String(Math.floor(index / 2) + 1).padStart(2, '0')}`,
					time: index % 2 === 0 ? '12:30' : '18:30',
					plannedCookUserId: SAM,
					plannedYield: 4
				}),
				conflictGroups: allMealConflictGroups,
				operation: 'upsert'
			});
		}
		const key = await createKey({ households: [MCP_TEST_HOUSEHOLD] });
		const plan = await callTool(key, 'list_household_plan', {
			startDate: '2026-09-01',
			endDate: '2026-09-30'
		});
		expect(plan.value).toMatchObject({ nextOffset: null });
		expect(plan.value.meals).toHaveLength(60);
		expect(tokensAtMost(plan.text)).toBeLessThanOrEqual(10_000);

		const { meal } = (await callTool(key, 'get_household_meal', { mealId: plan.value.meals[0].id }))
			.value;
		expect(meal.ingredients).toHaveLength(12);
		expect(meal.instructions).toHaveLength(8);
	});

	test('list_user_recipes leaves out what get_user_recipe returns', async () => {
		const key = await createKey();
		await callTool(key, 'create_user_recipe', {
			recipe: { title: 'Soup', ingredients: ['1 onion'], instructions: ['Simmer.'] }
		});
		const [listed] = (await callTool(key, 'list_user_recipes')).value.recipes;
		expect(listed).toMatchObject({ title: 'Soup', archived: false, hasPicture: false });
		expect(listed).not.toHaveProperty('ingredients');
		const { recipe } = (await callTool(key, 'get_user_recipe', { recipeId: listed.id })).value;
		expect(recipe.ingredients).toHaveLength(1);

		await callTool(key, 'delete_user_recipe', { recipeId: listed.id });
		const [archived] = (await callTool(key, 'list_user_recipes', { includeArchived: true })).value
			.recipes;
		expect(archived).toMatchObject({ id: listed.id, archived: true });
		const kept = await callTool(key, 'get_user_recipe', { recipeId: archived.id });
		expect(kept.value.recipe.ingredients).toHaveLength(1);
		const edit = await callTool(key, 'update_user_recipe', {
			recipeId: archived.id,
			patch: { title: 'Stew' }
		});
		expect(edit.value).toMatchObject({ code: 'not_found' });
	});
});

describe('household members', () => {
	test('come with a name, role, and IDs, and never with an email address', async () => {
		const answer = await callTool(
			await createKey({ households: [MCP_TEST_HOUSEHOLD] }),
			'list_user_households'
		);
		expect(answer.value.households).toHaveLength(1);
		expect(answer.value.households[0].members).toEqual([
			{
				name: 'Alice de Vries',
				roleSlug: 'admin',
				userId: MCP_TEST_USER,
				membershipId: `membership_${MCP_TEST_HOUSEHOLD}`,
				isKeyOwner: true
			},
			{
				name: 'Sam Jansen',
				roleSlug: 'member',
				userId: SAM,
				membershipId: `membership_${MCP_TEST_HOUSEHOLD}_${SAM}`,
				isKeyOwner: false
			},
			{
				name: null,
				roleSlug: 'child',
				userId: NAMELESS,
				membershipId: `membership_${MCP_TEST_HOUSEHOLD}_${NAMELESS}`,
				isKeyOwner: false
			}
		]);
		expect(answer.text).not.toContain('@');
	});

	test('of a household outside the key stay out', async () => {
		const answer = await callTool(await createKey({ households: [CABIN] }), 'list_user_households');
		expect(answer.text).toContain('Robin Cabin');
		expect(answer.text).not.toContain(SAM);
		expect(answer.text).not.toContain('Sam Jansen');
	});

	test('need the permission to read households', async () => {
		const answer = await callTool(
			await createKey({ without: 'households:read' }),
			'list_user_households'
		);
		expect(answer.value).toMatchObject({ code: 'insufficient_scope' });
		expect(answer.text).not.toContain('Sam');
	});

	test('who were removed are gone, wherever the removal happened', async () => {
		const key = await createKey({ households: [MCP_TEST_HOUSEHOLD] });
		// In WorkOS, before Maal heard of it.
		members = members.filter(({ userId }) => userId !== NAMELESS);
		// In Maal, while WorkOS still answers with an older list.
		await database
			.prepare("UPDATE household_memberships SET status = 'revoked' WHERE workos_user_id = ?")
			.bind(SAM)
			.run();
		const [household] = (await callTool(key, 'list_user_households')).value.households;
		expect(household.members.map(({ userId }: { userId: string }) => userId)).toEqual([
			MCP_TEST_USER
		]);
	});

	test('are nothing to a removed member’s own assistant', async () => {
		const key = await createKey({ ownerUserId: SAM });
		expect((await callTool(key, 'list_user_households')).text).toContain('Alice de Vries');
		members = members.filter(({ userId }) => userId !== SAM);
		const response = await post(
			key,
			new Request('https://maal.test/mcp', { method: 'POST', body: '{}' })
		);
		expect(response.status).toBe(403);
		expect(await response.text()).not.toContain('Alice');
	});
});

describe('foods people added', () => {
	test('that a household keeps show only to an assistant of that household', async () => {
		const kept = await addFood('Zanzibar crunch', { householdId: MCP_TEST_HOUSEHOLD });
		const everywhere = await createKey();
		expect(await foodIds(everywhere, 'zanzibar')).toEqual([kept]);
		expect(await foodIds(await createKey({ ownerUserId: SAM }), 'zanzibar')).toEqual([kept]);
		// Someone outside it, a key for another household, and a search in another household.
		expect(await foodIds(await createKey({ ownerUserId: CABIN_FRIEND }), 'zanzibar')).toEqual([]);
		expect(await foodIds(await createKey({ households: [CABIN] }), 'zanzibar')).toEqual([]);
		expect(await foodIds(everywhere, 'zanzibar', { householdId: CABIN })).toEqual([]);
	});

	test('that are in review show to the housemates of who added them, until they leave', async () => {
		const added = await addFood('Zanzibar crunch', { submittedBy: SAM });
		const key = await createKey();
		expect(await foodIds(key, 'zanzibar')).toEqual([added]);
		expect(await foodIds(await createKey({ households: [CABIN] }), 'zanzibar')).toEqual([]);
		await database
			.prepare("UPDATE household_memberships SET status = 'revoked' WHERE workos_user_id = ?")
			.bind(SAM)
			.run();
		expect(await foodIds(key, 'zanzibar')).toEqual([]);
	});

	test('give away no name that a household added to a food everyone has', async () => {
		await database
			.prepare(
				`INSERT INTO food_aliases (id, food_id, alias, locale, status, source, household_id)
				 VALUES (?, 'onion', 'Grandma’s tears', 'en-US', 'in_review', 'community', ?)`
			)
			.bind(crypto.randomUUID(), MCP_TEST_HOUSEHOLD)
			.run();
		expect(await foodIds(await createKey(), 'grandma')).toEqual(['onion']);
		expect(await foodIds(await createKey({ households: [CABIN] }), 'grandma')).toEqual([]);
	});

	test('stay out for a household where the person may not read recipes', async () => {
		await addFood('Zanzibar crunch', { householdId: CABIN });
		const known = await addFood('Zanzibar cream', { householdId: MCP_TEST_HOUSEHOLD });
		cabinPermissions = MCP_TEST_PERMISSIONS.filter((permission) => permission !== 'recipes:read');
		expect(await foodIds(await createKey(), 'zanzibar')).toEqual([known]);
	});

	test('need the permission to read the food profile', async () => {
		await addFood('Zanzibar crunch', { householdId: MCP_TEST_HOUSEHOLD });
		const answer = await callTool(
			await createKey({ without: 'food_profile:read' }),
			'search_foods',
			{ query: 'zanzibar' }
		);
		expect(answer.value).toMatchObject({ code: 'insufficient_scope' });
		expect(answer.text).not.toContain('crunch');
	});
});
