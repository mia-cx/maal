/**
 * Whose a stored row is, is what D1 says, never what a submitted record names (spec §8.1). Every
 * test sends real requests to the sync endpoint and compares everything D1 holds before and after.
 */
import { Miniflare } from 'miniflare';
import { uuidv7 } from 'uuidv7';
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';

import { derivedId } from '$lib/domain/contracts/derived-id.js';
import type { RecipeAggregate } from '$lib/domain/recipes/schema.js';
import { D1RemoteDomainPort } from '$lib/server/domain/remote-port.js';
import { HouseholdAdministrationRepository } from '$lib/server/household-administration/repository.js';
import { authenticateSyncSlot } from '$lib/server/sync/auth.js';
import { handleUserSyncRequest } from '$lib/server/sync/http.js';

import { commitBeforeBatch, commitBetweenReads } from './d1-interleave.js';
import { D1_TEST_WORKER, applyD1Migrations, readD1MigrationFiles } from './d1-test-migrations.js';

// Signing in needs WorkOS. Everything after it runs for real.
vi.mock('$lib/server/sync/auth.js', () => ({ authenticateSyncSlot: vi.fn() }));

const FAMILY = 'org_family';
const OTHER = 'org_other';
/** Bob shares a household with Alice, Mallory shares none, and Carol is in both households. */
const MEMBERS = {
	alice: [FAMILY],
	bob: [FAMILY],
	mallory: [OTHER],
	carol: [FAMILY, OTHER]
} as const;
type Person = keyof typeof MEMBERS;
const PERMISSIONS = [
	'households:write',
	'recipes:read',
	'recipes:write',
	'meals:read',
	'meals:write'
] as const;
const deviceId = uuidv7();
/** Recent, so nothing is too old to win. */
const at = new Date(Date.now() - 60_000).toISOString();

let miniflare: Miniflare;
let database: D1Database;

beforeAll(async () => {
	miniflare = new Miniflare(D1_TEST_WORKER);
	database = await miniflare.getD1Database('DB');
	await applyD1Migrations(database, await readD1MigrationFiles());
});

afterAll(async () => {
	await miniflare.dispose();
});

/** One database for all, because making one takes longer than a test. Each starts from this. */
beforeEach(async () => {
	const run = (sql: string, ...binds: unknown[]) => database.prepare(sql).bind(...binds);
	await database.batch([
		// Everything else hangs off the people and households.
		...['households', 'users'].map((table) => run(`DELETE FROM ${table}`)),
		...['food_aliases', 'unit_aliases', 'food_weights', 'foods', 'units'].map((table) =>
			run(`DELETE FROM ${table} WHERE status = 'in_review'`)
		),
		...['changes', 'entity_versions', 'mutation_receipts', 'scope_state', 'tombstones'].map(
			(table) => run(`DELETE FROM sync_${table}`)
		),
		...Object.keys(MEMBERS).map((person) =>
			run('INSERT INTO users (workos_user_id) VALUES (?)', person)
		),
		...[FAMILY, OTHER].flatMap((household) => [
			run('INSERT INTO households (household_id) VALUES (?)', household),
			run(
				`INSERT INTO billing_subscriptions
				 (household_id, stripe_customer_id, stripe_subscription_id, stripe_price_id, status,
				  current_period_end) VALUES (?1, 'cus_' || ?1, 'sub_' || ?1, 'price', 'active', ?2)`,
				household,
				'2099-01-01T00:00:00.000Z'
			)
		]),
		...Object.entries(MEMBERS).flatMap(([person, households]) =>
			households.map((household) =>
				run(
					`INSERT INTO household_memberships
					 (membership_id, household_id, workos_user_id, role_slug, permissions, status,
					  workos_created_at, last_verified_at) VALUES (?, ?, ?, 'member', ?, 'active', ?, ?)`,
					`${person}:${household}`,
					household,
					person,
					JSON.stringify(PERMISSIONS),
					at,
					at
				)
			)
		)
	]);
});

interface Write {
	readonly entityKind: string;
	readonly aggregate: Record<string, unknown>;
	readonly groups?: readonly string[];
	/** The household it is sent to; a personal record without one. */
	readonly household?: string;
	readonly occurredAt?: string;
}

const mutationOf = ({ entityKind, aggregate, groups, occurredAt = at }: Write) => ({
	schemaVersion: 1,
	mutationId: uuidv7(),
	originDeviceId: deviceId,
	entityKind,
	entityId: entityKind === 'household' ? aggregate.householdId : aggregate.id,
	conflictGroups: groups ?? ['row'],
	operation: aggregate.deletedAt === null ? 'upsert' : 'delete',
	occurredAt,
	aggregate
});

const request = async (
	person: Person,
	operation: 'pull' | 'push' | 'bootstrap' | 'backfill',
	household: string | undefined,
	body: Record<string, unknown>,
	target = database
) => {
	vi.mocked(authenticateSyncSlot).mockResolvedValue({
		authSlotId: `slot_${person}`,
		workosUserId: person,
		activeOrganizationIds: [...MEMBERS[person]],
		activeMemberships: MEMBERS[person].map((householdId) => ({
			membershipId: `${person}:${householdId}`,
			householdId,
			householdName: householdId,
			roleSlug: 'member',
			permissions: [...PERMISSIONS]
		}))
	});
	const response = await handleUserSyncRequest(
		{
			cookies: {} as never,
			params: {},
			platform: { env: { DB: target } } as never,
			request: new Request(`https://maal.test/sync/${operation}`, {
				method: 'POST',
				body: JSON.stringify({
					protocolVersion: 1,
					deviceId,
					audience: household ? { kind: 'household', id: household } : { kind: 'user', id: person },
					...body
				})
			})
		},
		operation
	);
	return { status: response.status, body: (await response.json()) as Record<string, unknown> };
};

/** Sends records and returns the status of each, with its refusal code. */
const send = async (
	person: Person,
	writes: readonly Write[],
	{ via = 'push', target = database }: { via?: 'push' | 'backfill'; target?: D1Database } = {}
): Promise<string[]> => {
	const { status, body } = await request(
		person,
		via,
		writes[0]!.household,
		{
			mutations: writes.map(mutationOf),
			...(via === 'push'
				? { baseCursor: null }
				: {
						checkpoint: {
							entityKind: writes[0]!.entityKind,
							lastAggregateId: null,
							processedCount: 0,
							priorityBoundary: null
						}
					})
		},
		target
	);
	if (status !== 200) return [`${status} ${JSON.stringify(body)}`];
	return (body.receipts as { status: string; errorCode?: string }[]).map(
		({ status, errorCode }) => errorCode ?? status
	);
};

/** Everything D1 holds, except what only says that a request was made. */
const everything = async (): Promise<Record<string, unknown[]>> => {
	const { results: tables } = await database
		.prepare(
			`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE '\\_%' ESCAPE '\\'
			 AND name NOT LIKE 'sqlite%' AND name NOT LIKE 'd1%'
			 AND name NOT IN ('sync_mutation_receipts', 'sync_devices')`
		)
		.all<{ name: string }>();
	const rows = await database.batch(
		// The catalog that ships is thousands of rows nobody here can write.
		tables.map(({ name }) =>
			database.prepare(
				`SELECT * FROM "${name}"${/^(foods|units|.*_aliases|food_weights)$/.test(name) ? " WHERE status = 'in_review'" : ''}`
			)
		)
	);
	return Object.fromEntries(tables.map(({ name }, index) => [name, rows[index]!.results]));
};

const stored = (id: string) => ({
	schemaVersion: 1,
	revision: 1,
	createdAt: at,
	updatedAt: at,
	deletedAt: null as string | null,
	conflictClocks: {},
	id
});
const deleted = (write: Write, extra: Record<string, unknown> = {}): Write => ({
	...write,
	aggregate: { ...write.aggregate, deletedAt: at, ...extra }
});

const source = {
	sourceYieldText: null,
	sourceClaimedMinutes: null,
	sourceDatePublished: null,
	sourceDateModified: null,
	sourceLanguage: null,
	sourceUrl: null,
	sourceSiteName: null,
	sourceAuthorName: null,
	sourcePublisherName: null,
	sourceIsBasedOnUrl: null,
	sourceImportedAt: at,
	sourceHtmlHash: null,
	sourceRatingValue: null,
	sourceRatingCount: null,
	sourceReviewCount: null,
	parseConfidence: null,
	ingredientConfidence: null,
	instructionConfidence: null,
	nutritionConfidence: null
};
const PART_KINDS = [
	'ingredients',
	'instructions',
	'instructionEvents',
	'applianceRequirements',
	'classifications',
	'media',
	'nutritionFacts'
] as const;
type PartIds = Record<(typeof PART_KINDS)[number], string>;
const newParts = (): PartIds =>
	Object.fromEntries(PART_KINDS.map((kind) => [kind, uuidv7()])) as PartIds;

/** One of every part a recipe or meal has. */
const partsOf = (owner: 'recipe' | 'meal', ids: PartIds, text: string) => ({
	ingredients: [
		{
			id: ids.ingredients,
			lineIndex: 0,
			originalText: text,
			sourceAmountText: null,
			sourceUnitLabel: null,
			sourceFoodLabel: text,
			foodId: null,
			quantity: null,
			quantityMax: null,
			unitId: null,
			baseUnitId: null,
			optional: false,
			confidence: 1,
			createdAt: at
		}
	],
	instructions: [
		{
			id: ids.instructions,
			stepIndex: 0,
			sectionName: null,
			text,
			durationMinutes: null,
			confidence: null,
			createdAt: at,
			updatedAt: at
		}
	],
	instructionEvents: [
		{
			id: ids.instructionEvents,
			[`${owner}InstructionId`]: ids.instructions,
			kind: 'action',
			appliance: null,
			sourceText: text,
			value: null,
			unitId: null,
			baseValue: null,
			baseUnitId: null,
			confidence: 1,
			createdAt: at
		}
	],
	applianceRequirements: [
		{
			id: ids.applianceRequirements,
			appliance: 'oven',
			required: true,
			source: 'user',
			confidence: 1,
			notes: text,
			createdAt: at,
			updatedAt: at
		}
	],
	classifications: [
		{
			id: ids.classifications,
			kind: 'keyword',
			value: text,
			normalizedValue: text,
			schemaOrgValue: null,
			locale: 'en-US',
			confidence: 1,
			createdAt: at
		}
	],
	media: [
		{
			id: ids.media,
			kind: 'image',
			position: 0,
			url: `https://example.com/${text}.jpg`,
			contentUrl: null,
			embedUrl: null,
			thumbnailUrl: null,
			name: null,
			caption: null,
			createdAt: at
		}
	],
	nutritionFacts: [
		{
			id: ids.nutritionFacts,
			nutrient: 'other',
			schemaOrgProperty: 'other',
			originalText: text,
			amount: null,
			unitId: null,
			baseAmount: null,
			baseUnitId: null,
			locale: 'en-US',
			confidence: 1,
			createdAt: at,
			updatedAt: at
		}
	]
});

const RECIPE_GROUPS = [
	'header',
	'ingredients',
	'instructions',
	'appliances',
	'classifications',
	'media',
	'nutrition',
	'deletion'
];
const recipe = (owner: string, id: string = uuidv7(), parts = newParts()): Write => ({
	entityKind: 'recipe',
	groups: RECIPE_GROUPS,
	aggregate: {
		...stored(id),
		ownerUserId: owner,
		savedFromHouseholdId: null,
		title: `${owner}’s soup`,
		description: null,
		imageUrl: null,
		prepTimeMinutes: null,
		cookTimeMinutes: null,
		totalTimeMinutes: null,
		yield: 4,
		...source,
		userNotes: null,
		...partsOf('recipe', parts, owner),
		searchTokens: []
	}
});
const purged = (owner: string, id: string): Write => ({
	entityKind: 'recipe',
	groups: RECIPE_GROUPS,
	aggregate: {
		...stored(id),
		deletedAt: at,
		ownerUserId: owner,
		purgedAt: at,
		retainUntil: '2099-01-01T00:00:00.000Z',
		purgeReason: 'permanent_delete',
		searchTokens: []
	}
});
const versionOf = (content: Write, id: string = uuidv7()): Write => ({
	entityKind: 'recipeVersion',
	aggregate: {
		...stored(id),
		recipeId: content.aggregate.id,
		ownerUserId: content.aggregate.ownerUserId,
		effectiveAt: at,
		recipe: content.aggregate
	}
});

const meal = (household: string, id: string = uuidv7(), parts = newParts()): Write => ({
	entityKind: 'meal',
	household,
	groups: ['header', 'schedule', 'status', 'source', ...RECIPE_GROUPS.slice(1)],
	aggregate: {
		...stored(id),
		householdId: household,
		sourceRecipeId: null,
		title: `Soup of ${household}`,
		description: null,
		imageUrl: null,
		date: '2026-08-22',
		time: null,
		sortOrder: null,
		plannedCookUserId: null,
		yield: 4,
		plannedYield: 4,
		status: 'planned',
		prepTimeMinutes: null,
		cookTimeMinutes: null,
		totalTimeMinutes: null,
		...source,
		notes: null,
		...partsOf('meal', parts, household)
	}
});
const followingMeal = (household: string, recipeId: unknown, id: string = uuidv7()): Write => ({
	entityKind: 'meal',
	household,
	groups: ['schedule', 'status', 'source'],
	aggregate: {
		...stored(id),
		householdId: household,
		sourceRecipeId: recipeId,
		followsRecipe: true,
		date: '2026-08-22',
		time: null,
		sortOrder: null,
		plannedCookUserId: null,
		plannedYield: 4,
		status: 'planned'
	}
});
const checkIn = (
	household: string,
	reporter: string,
	mealId: unknown,
	id: string = uuidv7()
): Write => ({
	entityKind: 'meal_check_in',
	household,
	groups: ['response'],
	aggregate: {
		...stored(id),
		reporterUserId: reporter,
		mealId,
		cookTimeMinutes: null,
		verdict: 'repeat',
		reason: reporter,
		recipeVersionId: null
	}
});

const inReview = (id: string, submitter: string | null, household: string | null) => ({
	...stored(id),
	status: 'in_review',
	source: 'community',
	submittedByUserId: submitter,
	householdId: household,
	correctsId: null
});
/** Every other kind a person syncs, as a record of `owner`. */
const PERSONAL: Record<string, (owner: string, id: string) => Record<string, unknown>> = {
	unit: (owner, id) => ({
		...inReview(id, owner, null),
		baseUnitId: 'grams',
		toBaseFactor: owner.length,
		toBaseOffset: 0
	}),
	unitAlias: (owner, id) => ({
		...inReview(id, owner, null),
		unitId: 'grams',
		baseUnitId: 'grams',
		alias: owner,
		pluralAlias: null,
		locale: 'en-US',
		sourceDomain: null,
		defaultForLocale: false
	}),
	food: (owner, id) => ({
		...inReview(id, owner, null),
		defaultMeasureUnitId: null,
		defaultMeasureBaseUnitId: null,
		mergedIntoId: null
	}),
	foodAlias: (owner, id) => ({
		...inReview(id, owner, null),
		foodId: 'flour',
		alias: owner,
		pluralAlias: null,
		locale: 'en-US',
		sourceDomain: null,
		defaultForLocale: false,
		defaultMeasureUnitId: null,
		defaultMeasureBaseUnitId: null
	}),
	foodWeight: (owner, id) => ({
		...inReview(id, owner, null),
		foodId: 'flour',
		unitId: 'cups',
		grams: owner.length
	}),
	userFoodPreference: (owner, id) => ({
		...stored(id),
		workosUserId: owner,
		foodId: 'flour',
		preference: 'disallowed',
		reason: owner
	}),
	userFoodDisplayPreference: (owner, id) => ({
		...stored(id),
		workosUserId: owner,
		foodId: 'flour',
		locale: 'en-US',
		preferredFoodAliasId: null,
		preferredMeasureUnitId: owner === 'alice' ? 'grams' : null,
		preferredMeasureBaseUnitId: owner === 'alice' ? 'grams' : null
	}),
	userUnitDisplayPreference: (owner, id) => ({
		...stored(id),
		workosUserId: owner,
		baseUnitId: 'grams',
		locale: owner === 'alice' ? 'en-US' : 'nl-NL',
		preferredUnitId: 'grams',
		preferredUnitAliasId: null
	})
};
/** Every other kind a household syncs, as a record of `household`. */
const HOUSEHOLD: Record<string, (household: string, id: string) => Record<string, unknown>> = {
	...Object.fromEntries(
		['unit', 'unitAlias', 'food', 'foodAlias', 'foodWeight'].map((kind) => [
			kind,
			(household: string, id: string) => ({
				...PERSONAL[kind]!(household, id),
				submittedByUserId: null,
				householdId: household
			})
		])
	),
	groceryMark: (household, id) => ({
		...stored(id),
		householdId: household,
		mealId: '01990c69-7f00-7000-8000-00000000000a',
		foodId: 'flour',
		label: household,
		kind: 'purchase',
		action: 'bought',
		quantity: 500,
		unitId: 'grams',
		unitLabel: null
	}),
	groceryItem: (household, id) => ({
		...stored(id),
		householdId: household,
		foodId: null,
		label: household,
		quantity: null,
		unitId: null,
		boughtAt: null
	}),
	pantryItem: (household, id) => ({
		...stored(id),
		householdId: household,
		foodId: 'flour',
		status: household === FAMILY ? 'have' : 'low',
		place: 'pantry',
		quantity: null,
		unitId: null,
		countedAt: null,
		boughtAt: null
	}),
	householdAppliance: (household, id) => ({
		...stored(id),
		householdId: household,
		appliance: 'oven',
		available: true,
		notes: household
	}),
	householdFoodDisplayPreference: (household, id) => ({
		...stored(id),
		householdId: household,
		foodId: 'flour',
		locale: household === FAMILY ? 'en-US' : 'nl-NL',
		preferredFoodAliasId: null,
		preferredMeasureUnitId: null,
		preferredMeasureBaseUnitId: null
	}),
	householdUnitDisplayPreference: (household, id) => ({
		...stored(id),
		householdId: household,
		baseUnitId: 'grams',
		locale: household === FAMILY ? 'en-US' : 'nl-NL',
		preferredUnitId: 'grams',
		preferredUnitAliasId: null
	})
};
const personal = (kind: string, owner: string, id: string = uuidv7()): Write => ({
	entityKind: kind,
	aggregate: PERSONAL[kind]!(owner, id)
});
const kept = (kind: string, household: string, id: string = uuidv7()): Write => ({
	entityKind: kind,
	household,
	aggregate: HOUSEHOLD[kind]!(household, id)
});
const idOf = (write: Write): string => String(write.aggregate.id);

const REFUSED = expect.stringMatching(
	/^(recipe_not_owned|record_not_owned|catalog_row_not_editable|recipe_version_immutable)$/
);

/** Stores `theirs` for its owner, then expects each attack to be refused and to change nothing. */
const expectRefused = async (
	victim: Person,
	theirs: readonly Write[],
	attacker: Person,
	attacks: readonly Write[]
): Promise<void> => {
	for (const write of theirs) await expect(send(victim, [write])).resolves.toEqual(['accepted']);
	const before = await everything();
	for (const attack of attacks) {
		for (const via of ['push', 'backfill'] as const) {
			await expect(send(attacker, [attack], { via })).resolves.toEqual([REFUSED]);
			expect(await everything()).toEqual(before);
		}
	}
};

describe.each(['bob', 'mallory'] as const)('%s and what is Alice’s own', (attacker) => {
	test.each(['overwrite', 'delete', 'purge'])('can’t %s her recipe', async (attack) => {
		const hers = recipe('alice');
		const mine = recipe(attacker, idOf(hers));
		await expectRefused('alice', [hers, versionOf(hers)], attacker, [
			attack === 'overwrite'
				? mine
				: attack === 'delete'
					? deleted(mine)
					: purged(attacker, idOf(hers))
		]);
	});

	test.each(PART_KINDS)('can’t take her recipe’s %s', async (part) => {
		const parts = newParts();
		const mine = recipe(attacker, uuidv7(), { ...newParts(), [part]: parts[part] });
		await expectRefused('alice', [recipe('alice', uuidv7(), parts)], attacker, [mine]);
	});

	test('can’t claim a purged recipe that meals still show, nor remove its versions', async () => {
		const hers = recipe('alice');
		await expectRefused(
			'alice',
			[
				hers,
				versionOf(hers),
				followingMeal(FAMILY, idOf(hers)),
				{ ...purged('alice', idOf(hers)) }
			],
			attacker,
			[recipe(attacker, idOf(hers)), purged(attacker, idOf(hers))]
		);
	});

	test('can’t version her recipe, or their own recipe with content that names hers', async () => {
		const hers = recipe('alice');
		const herVersion = versionOf(hers);
		const own = versionOf(recipe(attacker));
		await expectRefused('alice', [hers, herVersion], attacker, [
			versionOf(recipe(attacker, idOf(hers))),
			versionOf(recipe(attacker), idOf(herVersion)),
			{ ...own, aggregate: { ...own.aggregate, recipe: hers.aggregate } }
		]);
	});

	test.each(Object.keys(PERSONAL))('can’t overwrite or delete her %s', async (kind) => {
		const hers = personal(kind, 'alice');
		const mine = personal(kind, attacker, idOf(hers));
		await expectRefused('alice', [hers], attacker, [mine, deleted(mine)]);
	});
});

describe('someone in two households, and what one of them keeps', () => {
	test.each(['overwrite', 'delete'])('can’t %s its meal from the other', async (attack) => {
		const theirs = meal(FAMILY);
		const other = meal(OTHER, idOf(theirs));
		await expectRefused(
			'alice',
			[theirs],
			'carol',
			attack === 'delete' ? [deleted(other)] : [other]
		);
	});

	test.each(PART_KINDS)('can’t take its meal’s %s', async (part) => {
		const parts = newParts();
		const other = meal(OTHER, uuidv7(), { ...newParts(), [part]: parts[part] });
		await expectRefused('alice', [meal(FAMILY, uuidv7(), parts)], 'carol', [other]);
	});

	test('can’t take its check-ins, nor check in on its meals from the other', async () => {
		const [theirs, others] = [meal(FAMILY), meal(OTHER)];
		const own = checkIn(FAMILY, 'carol', idOf(theirs));
		await expect(send('mallory', [others])).resolves.toEqual(['accepted']);
		await expect(send('alice', [theirs])).resolves.toEqual(['accepted']);
		await expectRefused('carol', [own], 'carol', [
			checkIn(OTHER, 'carol', idOf(others), idOf(own)),
			deleted(checkIn(OTHER, 'carol', null, idOf(own)))
		]);
		await expect(send('carol', [checkIn(OTHER, 'carol', idOf(theirs))])).resolves.toEqual([
			'reference_missing'
		]);
	});

	test.each(Object.keys(HOUSEHOLD))('can’t overwrite or delete its %s', async (kind) => {
		const theirs = kept(kind, FAMILY);
		const other = kept(kind, OTHER, idOf(theirs));
		await expectRefused('alice', [theirs], 'carol', [other, deleted(other)]);
	});

	test('can’t change its settings from the other', async () => {
		const before = await everything();
		await expect(
			send('carol', [
				{
					entityKind: 'household',
					household: OTHER,
					groups: ['settings'],
					aggregate: { householdId: FAMILY, deletedAt: null }
				}
			])
		).resolves.toEqual([expect.stringContaining('400')]);
		expect(await everything()).toEqual(before);
	});
});

test('a housemate can’t take over, or delete, someone’s check-in', async () => {
	const [first, second] = [meal(FAMILY), meal(FAMILY)];
	const hers = checkIn(FAMILY, 'alice', idOf(first));
	await expectRefused('alice', [first, second, hers], 'bob', [
		checkIn(FAMILY, 'bob', idOf(second), idOf(hers)),
		deleted(checkIn(FAMILY, 'bob', null, idOf(hers)))
	]);
});

test('a refused record leaves the rest of the request, and the next one, alone', async () => {
	const hers = recipe('alice');
	await send('alice', [hers]);
	const [first, second] = [recipe('bob'), personal('userFoodPreference', 'bob')];
	await expect(send('bob', [first, recipe('bob', idOf(hers)), second])).resolves.toEqual([
		'accepted',
		'recipe_not_owned',
		'accepted'
	]);
	const { body } = await request('bob', 'pull', undefined, { after: 0, limit: 100 });
	expect((body.changes as { entityId: string }[]).map(({ entityId }) => entityId)).toEqual([
		idOf(first),
		idOf(second)
	]);
});

describe('two writes at once', () => {
	const parts = newParts();
	const id = uuidv7();
	const [recipeId, mealId] = [uuidv7(), uuidv7()];
	const cases: Record<string, { hers: Write; attacker: Person; mine: Write }> = {
		recipe: { hers: recipe('alice', id), attacker: 'mallory', mine: recipe('mallory', id) },
		'recipe purge': { hers: recipe('alice', id), attacker: 'mallory', mine: purged('mallory', id) },
		'recipe part': {
			hers: recipe('alice', id, parts),
			attacker: 'mallory',
			mine: recipe('mallory', uuidv7(), { ...newParts(), instructions: parts.instructions })
		},
		version: {
			hers: versionOf(recipe('alice', recipeId), id),
			attacker: 'mallory',
			mine: versionOf(recipe('mallory'), id)
		},
		'version of one recipe': {
			hers: versionOf(recipe('alice', recipeId)),
			attacker: 'mallory',
			mine: versionOf(recipe('mallory', recipeId))
		},
		...Object.fromEntries(
			Object.keys(PERSONAL).map((kind) => [
				kind,
				{
					hers: personal(kind, 'alice', id),
					attacker: 'mallory' as const,
					mine: personal(kind, 'mallory', id)
				}
			])
		),
		meal: { hers: meal(FAMILY, mealId), attacker: 'carol', mine: meal(OTHER, mealId) },
		'meal delete': {
			hers: meal(FAMILY, mealId),
			attacker: 'carol',
			mine: deleted(meal(OTHER, mealId))
		},
		'meal part': {
			hers: meal(FAMILY, mealId, parts),
			attacker: 'carol',
			mine: meal(OTHER, uuidv7(), { ...newParts(), media: parts.media })
		},
		'check-in': {
			hers: checkIn(FAMILY, 'alice', null, id),
			attacker: 'bob',
			mine: checkIn(FAMILY, 'bob', null, id)
		},
		...Object.fromEntries(
			Object.keys(HOUSEHOLD).map((kind) => [
				`household ${kind}`,
				{
					hers: kept(kind, FAMILY, id),
					attacker: 'carol' as const,
					mine: kept(kind, OTHER, id)
				}
			])
		)
	};

	test.each(Object.keys(cases))('the second %s is refused', async (name) => {
		const { hers, attacker, mine } = cases[name]!;
		let before: Record<string, unknown[]> = {};
		// Hers lands after every check on the attacker's record, right before it is written.
		const target = commitBeforeBatch(database, async () => {
			await expect(send('alice', [hers])).resolves.toEqual(['accepted']);
			before = await everything();
		});
		await expect(send(attacker, [mine], { target })).resolves.toEqual([REFUSED]);
		expect(await everything()).toEqual(before);
	});
});

/** Two devices that make the same thing while apart give it two IDs. */
describe('two IDs for one thing', () => {
	const dinner = meal(FAMILY);
	const cases: Record<string, () => Write> = {
		'check-in': () => checkIn(FAMILY, 'alice', idOf(dinner)),
		...Object.fromEntries(
			Object.keys(PERSONAL)
				.filter((kind) => kind.endsWith('Preference'))
				.map((kind) => [kind, () => personal(kind, 'alice')])
		),
		...Object.fromEntries(
			Object.keys(HOUSEHOLD)
				.filter((kind) => kind.startsWith('household'))
				.map((kind) => [kind, () => kept(kind, FAMILY)])
		)
	};
	const after = (minutes: number) => new Date(Date.parse(at) + minutes * 60_000).toISOString();
	const storedOf = async ({ entityKind, household }: Write) => {
		const { body } = await request('alice', 'bootstrap', household, {
			manifest: [],
			afterEntityKey: null,
			limit: 100
		});
		return (
			body.aggregates as { entityKind: string; entityId: string; occurredAt: string }[]
		).flatMap((change) =>
			change.entityKind === entityKind ? [[change.entityId, change.occurredAt]] : []
		);
	};

	test.each(Object.keys(cases))('%s: the newer one wins, under the stored ID', async (name) => {
		const make = cases[name]!;
		const [first, newer, older] = [
			make(),
			{ ...make(), occurredAt: after(0.5) },
			{ ...make(), occurredAt: after(0.25) }
		];
		await send('alice', [dinner]);
		await expect(send('alice', [first])).resolves.toEqual(['accepted']);

		const next = first.household ? meal(FAMILY) : recipe('alice');
		await expect(send('alice', [newer, next])).resolves.toEqual(['accepted', 'accepted']);
		await expect(send('alice', [older])).resolves.toEqual(['historical_loser']);
		await expect(storedOf(first)).resolves.toEqual([[idOf(first), newer.occurredAt]]);
	});

	test.each(Object.keys(cases))('%s: also when both arrive at once', async (name) => {
		const make = cases[name]!;
		const [first, newer] = [make(), { ...make(), occurredAt: after(0.5) }];
		await send('alice', [dinner]);
		const target = commitBeforeBatch(database, () => send('alice', [first]));
		await expect(send('alice', [newer], { target })).resolves.toEqual(['accepted']);
		await expect(storedOf(first)).resolves.toEqual([[idOf(first), newer.occurredAt]]);
	});
});

test('a recipe version that two devices restore is stored once', async () => {
	const hers = recipe('alice');
	const version = versionOf(hers);
	// The other device’s lands right after this one was found missing.
	const target = commitBetweenReads(database, 'AS foreign_recipe', () => send('alice', [version]));
	await expect(send('alice', [version], { target })).resolves.toEqual(['duplicate']);
	await expect(send('alice', [version])).resolves.toEqual(['duplicate']);
	const changed = versionOf({ ...hers, aggregate: { ...hers.aggregate, title: 'Other' } });
	await expect(
		send('alice', [{ ...changed, aggregate: { ...changed.aggregate, id: idOf(version) } }])
	).resolves.toEqual(['recipe_version_immutable']);
	const { body } = await request('alice', 'pull', undefined, { after: 0, limit: 100 });
	expect(body.changes).toMatchObject([{ entityId: idOf(version), resultingRevision: 1 }]);
});

test('the tools of an MCP key can’t write someone else’s recipe either', async () => {
	const hers = recipe('alice');
	await send('alice', [hers]);
	const before = await everything();
	await expect(
		new D1RemoteDomainPort(database, deviceId).writeUserRecipe({
			actorUserId: 'bob',
			aggregate: recipe('bob', idOf(hers)).aggregate as unknown as RecipeAggregate,
			conflictGroups: RECIPE_GROUPS,
			operation: 'upsert'
		})
	).rejects.toMatchObject({ code: 'write_rejected' });
	expect(await everything()).toEqual(before);
});

test.each(['before it starts', 'right before it is written'])(
	'nobody can hold up a member’s departure with a part ID it will need, %s',
	async (moment) => {
		const parts = newParts();
		const hers = recipe('alice', uuidv7(), parts);
		const followed = followingMeal(FAMILY, idOf(hers));
		for (const write of [hers, versionOf(hers), followed]) await send('alice', [write]);
		// A copy's part IDs follow from the meal's ID, so a former member can know them.
		const taken = derivedId(idOf(followed), parts.ingredients);
		const take = async () => {
			const other = meal(OTHER, uuidv7(), { ...newParts(), ingredients: taken });
			await expect(send('mallory', [other])).resolves.toEqual(['accepted']);
		};
		if (moment === 'before it starts') await take();
		const target =
			moment === 'before it starts' ? database : commitBeforeBatch(database, () => take());
		const ingredients = (household: string) =>
			database
				.prepare(
					`SELECT i.id, i.original_text FROM meal_ingredients i JOIN meals m ON m.id = i.meal_id
				 WHERE m.household_id = ?`
				)
				.bind(household)
				.all()
				.then(({ results }) => results);

		await new HouseholdAdministrationRepository(target).markMembershipRevoked(
			`alice:${FAMILY}`,
			new Date().toISOString()
		);

		await expect(ingredients(OTHER)).resolves.toEqual([{ id: taken, original_text: OTHER }]);
		await expect(ingredients(FAMILY)).resolves.toEqual([
			{ id: expect.not.stringContaining(taken), original_text: 'alice' }
		]);
		await expect(
			database
				.prepare("SELECT status FROM household_memberships WHERE workos_user_id = 'alice'")
				.first()
		).resolves.toEqual({ status: 'revoked' });
	}
);

test('nobody can hold up a member’s departure with foods and units nobody has', async () => {
	const hers = recipe('alice');
	const unknown = { unitId: uuidv7(), baseUnitId: 'grams' };
	const foodId = uuidv7();
	const withUnknown = (property: string, fields: Record<string, unknown>) => ({
		[property]: (hers.aggregate[property] as object[]).map((part) => ({ ...part, ...fields }))
	});
	const version = versionOf({
		...hers,
		aggregate: {
			...hers.aggregate,
			...withUnknown('ingredients', { ...unknown, foodId }),
			...withUnknown('nutritionFacts', unknown),
			...withUnknown('instructionEvents', {
				...unknown,
				kind: 'temperature',
				value: 180,
				baseValue: 180
			})
		}
	});
	for (const write of [hers, version, followingMeal(FAMILY, idOf(hers))]) {
		await expect(send('alice', [write])).resolves.toEqual(['accepted']);
	}

	await new HouseholdAdministrationRepository(database).markMembershipRevoked(
		`alice:${FAMILY}`,
		new Date().toISOString()
	);

	await expect(
		database
			.prepare(
				`SELECT i.original_text, i.food_id, i.unit_id, hm.status FROM meal_ingredients i
				 JOIN household_memberships hm ON hm.workos_user_id = 'alice'`
			)
			.all()
			.then(({ results }) => results)
	).resolves.toEqual([
		{ original_text: 'alice', food_id: foodId, unit_id: unknown.unitId, status: 'revoked' }
	]);
});

test('naming someone’s record in a request reads nothing of it', async () => {
	const hers = [recipe('alice'), personal('userFoodPreference', 'alice')];
	const theirs = [meal(FAMILY), kept('householdAppliance', FAMILY)];
	for (const write of [...hers, ...theirs]) await send('alice', [write]);
	const manifest = (writes: readonly Write[]) =>
		writes.map((write) => ({
			entityKind: write.entityKind,
			entityId: idOf(write),
			revision: 1,
			updatedAt: at,
			previousServerAck: false
		}));
	for (const [household, writes] of [
		[undefined, hers],
		[OTHER, theirs]
	] as const) {
		await expect(
			request('mallory', 'bootstrap', household, {
				manifest: manifest(writes),
				afterEntityKey: null,
				limit: 100
			})
		).resolves.toMatchObject({
			status: 200,
			body: {
				aggregates: [],
				instructions: writes.map(() => ({ action: 'keep_for_backfill' }))
			}
		});
		await expect(
			request('mallory', 'pull', household, { after: 0, limit: 100 })
		).resolves.toMatchObject({ status: 200, body: { changes: [] } });
	}
	await expect(request('mallory', 'pull', FAMILY, { after: 0, limit: 100 })).resolves.toMatchObject(
		{ status: 403 }
	);
	await expect(
		request('mallory', 'pull', undefined, {
			audience: { kind: 'user', id: 'alice' },
			after: 0,
			limit: 100
		})
	).resolves.toMatchObject({ status: 403 });
});
