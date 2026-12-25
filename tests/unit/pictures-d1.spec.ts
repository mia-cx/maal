import type { Miniflare } from 'miniflare';
import { uuidv7 } from 'uuidv7';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

vi.mock('$lib/server/sync/auth.js', () => ({ authenticateSyncSlot: vi.fn() }));

import type { LiveMeal } from '$lib/domain/meals/schema.js';
import { newPictureId, pictureAddress } from '$lib/domain/pictures.js';
import type { RecipeAggregate } from '$lib/domain/recipes/schema.js';
import { BillingRepository, purgeExpiredHouseholds } from '$lib/server/billing/index.js';
import { releasePurgedReferences } from '$lib/server/billing/purge-references.js';
import {
	D1RemoteDomainPort,
	allMealConflictGroups,
	allRecipeConflictGroups,
	createRecipeAggregate,
	followRecipeAsMeal
} from '$lib/server/domain/remote-port.js';
import { HouseholdAdministrationRepository } from '$lib/server/household-administration/repository.js';
import { candidateFromToolRecipe, customMealFromArgs } from '$lib/server/mcp/builders.js';
import { withErrorReports } from '$lib/server/observability/report-error.js';
import { getPicture, putPicture } from '$lib/server/pictures/http.js';
import { deleteUnusedPictures } from '$lib/server/pictures/store.js';
import { authenticateSyncSlot } from '$lib/server/sync/auth.js';

import { PUT } from '../../src/routes/api/auth-slots/[slot]/pictures/[pictureId]/+server.js';

import { MCP_TEST_DEVICE, createMcpTestDatabase } from './mcp-test-helpers.js';

const NOW = '2026-08-22T12:00:00.000Z';
const A_MONTH_LATER = '2026-09-21T12:00:00.000Z';
const PERMISSIONS = ['recipes:read', 'recipes:write', 'meals:read', 'meals:write'] as const;

/** The smallest file the server takes for a WebP: a header and one image chunk, 8 px on each side. */
const webp = (...pixels: number[]): Uint8Array<ArrayBuffer> => {
	const image = [0, 0, 0, 0x9d, 0x01, 0x2a, 8, 0, 8, 0, ...pixels];
	const bytes = new Uint8Array(20 + image.length);
	const view = new DataView(bytes.buffer);
	bytes.set(new TextEncoder().encode('RIFF----WEBPVP8 '));
	view.setUint32(4, bytes.byteLength - 8, true);
	view.setUint32(16, image.length, true);
	bytes.set(image, 20);
	return bytes;
};
const PICTURE = webp(1, 2, 3, 4);
const OTHER_PICTURE = webp(9, 9);

let miniflare: Miniflare;
let database: D1Database;
let bucket: R2Bucket;
let port: D1RemoteDomainPort;

beforeEach(async () => {
	({ miniflare, database } = await createMcpTestDatabase());
	bucket = (await miniflare.getR2Bucket('IMAGES')) as unknown as R2Bucket;
	port = new D1RemoteDomainPort(database, MCP_TEST_DEVICE);
});

afterEach(async () => {
	await miniflare.dispose();
});

const run = (sql: string, ...values: (string | null)[]) =>
	database
		.prepare(sql)
		.bind(...values)
		.run();

const addHousehold = async (
	householdId: string,
	members: readonly string[],
	permissions: readonly string[] = PERMISSIONS
) => {
	await run('INSERT INTO households (household_id) VALUES (?)', householdId);
	await run(
		`INSERT INTO billing_subscriptions (household_id, stripe_customer_id, stripe_subscription_id,
		 stripe_price_id, status, current_period_end) VALUES (?1, ?1, ?1, 'price', 'active', ?2)`,
		householdId,
		'2027-08-22T12:00:00.000Z'
	);
	for (const userId of members) {
		await run('INSERT OR IGNORE INTO users (workos_user_id) VALUES (?)', userId);
		await run(
			`INSERT INTO household_memberships (membership_id, household_id, workos_user_id, role_slug,
			 permissions, status, workos_created_at, last_verified_at)
			 VALUES (?, ?, ?, 'member', ?, 'active', ?, ?)`,
			`${householdId}:${userId}`,
			householdId,
			userId,
			JSON.stringify(permissions),
			NOW,
			NOW
		);
	}
};

/** One person's request, with the households WorkOS says they are in now. */
const as = (
	userId: string,
	householdIds: readonly string[],
	id: string,
	permissions: readonly (typeof PERMISSIONS)[number][] = PERMISSIONS
) => ({
	database,
	bucket,
	id,
	now: NOW,
	actor: {
		authSlotId: `slot_${userId}`,
		workosUserId: userId,
		activeOrganizationIds: householdIds,
		activeMemberships: householdIds.map((householdId) => ({
			membershipId: `${householdId}:${userId}`,
			householdId,
			householdName: householdId,
			roleSlug: 'member' as const,
			permissions
		}))
	}
});

const upload = (body: Uint8Array<ArrayBuffer> = PICTURE) =>
	new Request('https://maal.is/picture', {
		method: 'PUT',
		headers: { 'content-length': String(body.byteLength) },
		body
	});

const put = async (...[request, body]: [ReturnType<typeof as>, Uint8Array<ArrayBuffer>?]) =>
	(await putPicture(request, upload(body))).status;
const get = async (request: ReturnType<typeof as>) => (await getPicture(request)).status;

/** Saves a recipe of `ownerUserId` that names the picture, through the same commit as their device. */
const addRecipe = async (ownerUserId: string, picture: string): Promise<RecipeAggregate> =>
	port.writeUserRecipe({
		actorUserId: ownerUserId,
		aggregate: createRecipeAggregate({
			ownerUserId,
			candidate: {
				...candidateFromToolRecipe({ title: 'Soup' }),
				imageUrl: pictureAddress(picture)
			}
		}),
		conflictGroups: allRecipeConflictGroups,
		operation: 'upsert'
	});

const writeMeal = (
	actorUserId: string,
	householdId: string,
	aggregate: LiveMeal,
	operation: 'upsert' | 'delete' = 'upsert'
) =>
	port.writeHouseholdMeal({
		actorUserId,
		householdId,
		aggregate,
		conflictGroups: allMealConflictGroups,
		operation
	});

/** Gives a recipe or meal a line with a food that a household about to be purged owns. */
const useFoodOf = async (householdId: string, kind: 'recipe' | 'meal', id: string) => {
	await run('INSERT OR IGNORE INTO households (household_id) VALUES (?)', householdId);
	await run(
		"INSERT OR IGNORE INTO foods (id, source, household_id) VALUES ('crisp', 'community', ?)",
		householdId
	);
	await run(
		`INSERT INTO ${kind}_ingredients (id, ${kind}_id, line_index, original_text, source_food_label,
		 food_id) VALUES (?, ?, 0, 'chili crisp', 'chili crisp', 'crisp')`,
		uuidv7(),
		id
	);
};

/** Saves a meal with content of its own that names the picture. */
const addMeal = (actorUserId: string, householdId: string, picture: string) =>
	writeMeal(actorUserId, householdId, {
		...customMealFromArgs({ actorUserId, householdId, custom: { title: 'Soup' } }),
		imageUrl: pictureAddress(picture)
	});

const followRecipe = (actorUserId: string, householdId: string, recipe: RecipeAggregate) =>
	writeMeal(actorUserId, householdId, followRecipeAsMeal({ recipe, householdId }));

const leave = (householdId: string, userId: string) =>
	new HouseholdAdministrationRepository(database).markMembershipRevoked(
		`${householdId}:${userId}`,
		NOW
	);

const leftInStorage = async () => ({
	rows: (await database.prepare('SELECT id FROM pictures').all()).results.length,
	objects: (await bucket.list()).objects.length
});

const cleanUp = () => deleteUnusedPictures({ database, bucket }, A_MONTH_LATER);

let picture: string;

describe('who can fetch an uploaded picture', () => {
	let recipe: RecipeAggregate;

	beforeEach(async () => {
		picture = await newPictureId('alice', PICTURE.buffer);
		await addHousehold('org_home', ['alice', 'bob']);
		await addHousehold('org_other', ['mallory']);
		expect(await put(as('alice', ['org_home'], picture))).toBe(204);
		recipe = await addRecipe('alice', picture);
	});

	test('its owner gets the same bytes back', async () => {
		const response = await getPicture(as('alice', ['org_home'], picture));
		expect(response.status).toBe(200);
		expect(response.headers.get('content-type')).toBe('image/webp');
		expect(new Uint8Array(await response.arrayBuffer())).toEqual(PICTURE);
	});

	test('its owner needs a household with the plan, and no permission there', async () => {
		await addHousehold('org_guest', ['carol'], []);
		const own = await newPictureId('carol', PICTURE.buffer);
		const request = as('carol', ['org_guest'], own, []);
		expect(await put(request)).toBe(204);
		expect(await get(request)).toBe(200);
	});

	test('a household member gets it once a meal there follows the recipe', async () => {
		const request = as('bob', ['org_home'], picture);
		expect(await get(request)).toBe(404);
		await followRecipe('alice', 'org_home', recipe);
		expect(await get(request)).toBe(200);
	});

	test('a household keeps it in its meals after the owner left, and the person who left another does not', async () => {
		await followRecipe('alice', 'org_home', recipe);
		await leave('org_home', 'alice');
		expect(await get(as('bob', ['org_home'], picture))).toBe(200);

		await leave('org_home', 'bob');
		expect(await get(as('bob', [], picture))).toBe(404);
	});

	test('a household keeps it when the copy comes from the recipe itself', async () => {
		await followRecipe('alice', 'org_home', recipe);
		await run('DELETE FROM recipe_versions WHERE recipe_id = ?', recipe.id);
		await leave('org_home', 'alice');
		expect(await get(as('bob', ['org_home'], picture))).toBe(200);
	});

	test('a household also sees one that uploads only after its owner left', async () => {
		const late = await newPictureId('alice', OTHER_PICTURE.buffer);
		await followRecipe('alice', 'org_home', await addRecipe('alice', late));
		await addHousehold('org_new', ['alice']);
		await leave('org_home', 'alice');
		expect(await get(as('bob', ['org_home'], late))).toBe(404);
		expect(await put(as('alice', ['org_new'], late), OTHER_PICTURE)).toBe(204);
		expect(await get(as('bob', ['org_home'], late))).toBe(200);
	});

	test('a household keeps it when its owner joins again under a new membership', async () => {
		await followRecipe('alice', 'org_home', recipe);
		const administration = new HouseholdAdministrationRepository(database);
		await administration.projectMembership(
			{
				id: 'org_home:alice again',
				householdId: 'org_home',
				workosUserId: 'alice',
				roleSlug: 'member',
				permissions: PERMISSIONS,
				directoryManaged: false,
				createdAt: NOW,
				updatedAt: NOW
			},
			await administration.storedMemberships('org_home'),
			NOW
		);
		expect(
			await database.prepare('SELECT followed_recipe_id, image_url FROM meals').first()
		).toEqual({ followed_recipe_id: null, image_url: pictureAddress(picture) });
		expect(await get(as('bob', ['org_home'], picture))).toBe(200);
		await run('DELETE FROM recipes');
		await run('DELETE FROM recipe_versions');
		expect(await cleanUp()).toBe(0);
	});

	test('recipes and meals keep it when a purged household’s food leaves them', async () => {
		const meal = await addMeal('alice', 'org_home', picture);
		await followRecipe('alice', 'org_home', recipe);
		await useFoodOf('org_gone', 'recipe', recipe.id);
		await useFoodOf('org_gone', 'meal', meal!.id);
		await expect(releasePurgedReferences(database, 'org_gone')).resolves.toBe(true);
		for (const kind of ['recipe', 'meal']) {
			expect(await database.prepare(`SELECT food_id FROM ${kind}_ingredients`).first()).toEqual({
				food_id: null
			});
		}
		expect(await get(as('alice', ['org_home'], picture))).toBe(200);
		expect(await get(as('bob', ['org_home'], picture))).toBe(200);

		// Both uses hold it, and nothing the purge wrote holds it after they are gone.
		await run('DELETE FROM recipes');
		await run('DELETE FROM recipe_versions');
		expect(await cleanUp()).toBe(0);
		await run('DELETE FROM meals');
		expect(await cleanUp()).toBe(1);
		expect(await leftInStorage()).toEqual({ rows: 0, objects: 0 });
	});

	test('a member who edits a meal that shows it keeps it there', async () => {
		const following = await followRecipe('alice', 'org_home', recipe);
		await writeMeal('bob', 'org_home', {
			...customMealFromArgs({
				actorUserId: 'bob',
				householdId: 'org_home',
				custom: { title: 'Better soup' }
			}),
			id: following!.id,
			imageUrl: pictureAddress(picture)
		});
		expect(await database.prepare('SELECT followed_recipe_id, title FROM meals').first()).toEqual({
			followed_recipe_id: null,
			title: 'Better soup'
		});
		expect(await get(as('bob', ['org_home'], picture))).toBe(200);
		expect(await cleanUp()).toBe(0);
	});

	test('nobody uploads or fetches without the plan', async () => {
		await followRecipe('alice', 'org_home', recipe);
		await run("UPDATE billing_subscriptions SET status = 'canceled'");
		const denied = { _tag: 'SyncCapabilityDenied' };
		await expect(get(as('alice', ['org_home'], picture))).rejects.toMatchObject(denied);
		await expect(put(as('alice', ['org_home'], picture))).rejects.toMatchObject(denied);
		expect(await get(as('bob', ['org_home'], picture))).toBe(404);
	});
});

describe('someone who only knows the ID of another person’s picture', () => {
	/** Each attacker, and the household they are in now. */
	const attackers = [
		['a stranger', 'mallory', 'org_other'],
		['a member of the same household', 'bob', 'org_home'],
		['someone who left the household', 'carol', 'org_other']
	] as const;

	beforeEach(async () => {
		picture = await newPictureId('alice', PICTURE.buffer);
		await addHousehold('org_home', ['alice', 'bob', 'carol']);
		await addHousehold('org_other', ['mallory', 'carol']);
		await leave('org_home', 'carol');
	});

	/** Names the picture everywhere the attacker can write. */
	const nameEverywhere = async (attacker: string, householdId: string) => {
		const recipe = await addRecipe(attacker, picture);
		await followRecipe(attacker, householdId, recipe);
		await addMeal(attacker, householdId, picture);
	};

	const expectUntouched = async () => {
		const response = await getPicture(as('alice', ['org_home'], picture));
		expect(response.status).toBe(200);
		expect(new Uint8Array(await response.arrayBuffer())).toEqual(PICTURE);
	};

	test.each(attackers)('%s cannot read, replace or claim it', async (_who, attacker, home) => {
		await put(as('alice', ['org_home'], picture));
		const request = as(attacker, [home], picture);
		await nameEverywhere(attacker, home);
		expect(await get(request)).toBe(404);
		expect(await put(request, PICTURE)).toBe(409);
		expect(await put(request, OTHER_PICTURE)).toBe(409);
		await expectUntouched();
	});

	test.each([
		[
			'its owner moves the meal',
			(meal: LiveMeal) => writeMeal('alice', 'org_home', { ...meal, date: '2099-01-01' as const })
		],
		[
			'its owner brings the deleted meal back',
			async (meal: LiveMeal) => {
				await writeMeal('bob', 'org_home', meal, 'delete');
				await writeMeal('alice', 'org_home', meal);
			}
		],
		[
			'the server takes a purged household’s food out of the meal',
			async (meal: LiveMeal) => {
				await useFoodOf('org_gone', 'meal', meal.id);
				await expect(releasePurgedReferences(database, 'org_gone')).resolves.toBe(true);
			}
		]
	])('gets nothing by putting it in a meal, also when %s', async (_what, change) => {
		await put(as('alice', ['org_home'], picture));
		const meal = await addMeal('bob', 'org_home', picture);
		await change(meal!);
		expect(await get(as('bob', ['org_home'], picture))).toBe(404);
	});

	test('a member of two households cannot carry it from one to the other', async () => {
		await put(as('alice', ['org_home'], picture));
		await addHousehold('org_second', ['alice', 'bob', 'dave']);
		await followRecipe('alice', 'org_home', await addRecipe('alice', picture));
		expect(await get(as('bob', ['org_home', 'org_second'], picture))).toBe(200);

		// Its owner is a member there too, and shared it only at home.
		await nameEverywhere('bob', 'org_second');
		expect(await get(as('dave', ['org_second'], picture))).toBe(404);
		await leave('org_home', 'bob');
		expect(await get(as('bob', ['org_second'], picture))).toBe(404);

		await addMeal('alice', 'org_second', picture);
		expect(await get(as('dave', ['org_second'], picture))).toBe(200);
	});

	test.each(attackers)(
		'%s cannot take it before its owner uploads it',
		async (_who, attacker, home) => {
			const request = as(attacker, [home], picture);
			await nameEverywhere(attacker, home);
			expect(await put(request, PICTURE)).toBe(409);
			expect(await put(request, OTHER_PICTURE)).toBe(409);
			// Leaving turns the attacker's meal into a copy, which must not share it either.
			await leave(home, attacker);
			await addHousehold('org_next', [attacker]);
			await nameEverywhere(attacker, 'org_next');

			expect(await put(as('alice', ['org_home'], picture))).toBe(204);
			expect(await get(as(attacker, ['org_next'], picture))).toBe(404);
			const mate = home === 'org_home' ? 'bob' : 'mallory';
			if (mate !== attacker) expect(await get(as(mate, [home], picture))).toBe(404);
			await expectUntouched();
		}
	);

	test.each(attackers)('%s cannot delete it or keep it', async (_who, attacker, home) => {
		await put(as('alice', ['org_home'], picture));
		await nameEverywhere(attacker, home);
		const recipe = await addRecipe('alice', picture);
		// The attacker takes back every use of their own.
		for (const table of ['recipes', 'recipe_versions']) {
			await run(`DELETE FROM ${table} WHERE owner_user_id = ?`, attacker);
		}
		await run('DELETE FROM meals WHERE household_id = ?', home);
		expect(await cleanUp()).toBe(0);
		await expectUntouched();

		await nameEverywhere(attacker, home);
		await run('DELETE FROM recipes WHERE id = ?', recipe.id);
		await run('DELETE FROM recipe_versions WHERE recipe_id = ?', recipe.id);
		expect(await cleanUp()).toBe(1);
		expect(await leftInStorage()).toEqual({ rows: 0, objects: 0 });
	});
});

test.each([
	['is not an image', () => upload(new TextEncoder().encode('<svg onload="alert(1)">')), 415],
	['is too large', () => upload(new Uint8Array(3 * 1024 * 1024 + 1)), 413]
])('refuses an upload that %s', async (_reason, request, status) => {
	await addHousehold('org_home', ['alice']);
	expect((await putPicture(as('alice', ['org_home'], uuidv7()), request())).status).toBe(status);
	expect(await leftInStorage()).toEqual({ rows: 0, objects: 0 });
});

describe('what Sentry hears of an upload', () => {
	const send = vi.fn<typeof fetch>(async () => new Response('{}'));

	/** Sends a picture through the route, as the Worker runs it. Returns the status and what was sent. */
	const upload = async (body: Uint8Array<ArrayBuffer>, images: R2Bucket) => {
		const id = await newPictureId('alice', body.buffer);
		vi.mocked(authenticateSyncSlot).mockResolvedValue(as('alice', ['org_home'], id).actor);
		vi.stubGlobal('fetch', send);
		const waiting: Promise<unknown>[] = [];
		const env = { DB: database, IMAGES: images, SENTRY_DSN: 'https://key@sentry.example/1' };
		const { status } = await withErrorReports(
			{ env: env as never, ctx: { waitUntil: (promise) => void waiting.push(promise) } },
			() =>
				PUT({
					params: { slot: 'slot_alice', pictureId: id },
					platform: { env },
					request: new Request(`https://maal.is/pictures/${id}`, {
						method: 'PUT',
						headers: { 'content-length': String(body.byteLength) },
						body
					})
				} as never)
		);
		await Promise.all(waiting);
		vi.unstubAllGlobals();
		return { id, status, sent: send.mock.calls.map(([, init]) => String(init?.body)) };
	};

	beforeEach(async () => {
		send.mockClear();
		// Any day in this household's plan: the route reads the real clock.
		await addHousehold('org_home', ['alice']);
		await run("UPDATE billing_subscriptions SET current_period_end = '2099-01-01T00:00:00.000Z'");
	});

	test('nothing about a file the person can replace', async () => {
		const text = new TextEncoder().encode('not a photo');
		const large = new Uint8Array(3 * 1024 * 1024 + 1);
		expect(await upload(text, bucket)).toMatchObject({ status: 415, sent: [] });
		expect(await upload(large, bucket)).toMatchObject({ status: 413, sent: [] });
	});

	test('that storage failed, without saying which picture', async () => {
		const down = {
			head: (key: string) => {
				const error = new Error(`R2 can't reach ${key}`);
				error.stack = `Error: ${error.message}\n    at storePicture (worker.js:12:34)`;
				return Promise.reject(error);
			}
		} as unknown as R2Bucket;
		const { id, status, sent } = await upload(PICTURE, down);
		expect(status).toBe(503);
		expect(sent).toHaveLength(1);
		expect(sent[0]).toContain('storePicture');
		expect(sent[0]).not.toContain(id);
	});
});

describe('the nightly cleanup', () => {
	beforeEach(async () => {
		picture = await newPictureId('alice', PICTURE.buffer);
		await addHousehold('org_home', ['alice', 'bob']);
		await put(as('alice', ['org_home'], picture));
	});

	test('deletes a picture only after its recipe, versions, and meal copies are gone', async () => {
		await addRecipe('alice', picture);
		await addMeal('alice', 'org_home', picture);
		for (const table of ['recipes', 'recipe_versions', 'meals']) {
			expect(await cleanUp()).toBe(0);
			await run(`DELETE FROM ${table}`);
		}
		expect(await cleanUp()).toBe(1);
		expect(await leftInStorage()).toEqual({ rows: 0, objects: 0 });
	});

	test('leaves a new upload whose recipe has not synced yet', async () => {
		expect(await deleteUnusedPictures({ database, bucket }, NOW)).toBe(0);
		expect(await leftInStorage()).toEqual({ rows: 1, objects: 1 });
	});

	test('never loses a picture that is uploaded again while it is being deleted', async () => {
		const request = as('alice', ['org_home'], picture);
		let during: number | undefined;
		const uploadsFirst = {
			delete: async (keys: string[]) => {
				during = await put(request);
				await bucket.delete(keys);
			}
		} as unknown as R2Bucket;
		await deleteUnusedPictures({ database, bucket: uploadsFirst }, A_MONTH_LATER);
		// The device tries again later.
		expect(during).toBe(423);
		expect(await put(request)).toBe(204);
		expect(await get(request)).toBe(200);
	});

	test('finishes what an interrupted run began', async () => {
		const failing = { delete: () => Promise.reject(new Error('R2 is down')) } as never;
		await expect(
			deleteUnusedPictures({ database, bucket: failing }, A_MONTH_LATER)
		).rejects.toThrow('R2 is down');
		expect(await cleanUp()).toBe(1);
		expect(await leftInStorage()).toEqual({ rows: 0, objects: 0 });
	});

	describe('of a household whose time to recover is over', () => {
		/** One night: the household purge, and then the pictures, as the scheduled job runs them. */
		const night = async (rowBatchSize?: number) => {
			const { purged } = await purgeExpiredHouseholds({
				repository: new BillingRepository(database),
				stripe: {} as never,
				now: A_MONTH_LATER,
				rowBatchSize,
				deleteWorkOSOrganization: async () => undefined
			});
			await cleanUp();
			return purged;
		};
		let bobs: string;

		// Bob's picture is only in a meal of the household. Alice's is in a recipe of her own too.
		beforeEach(async () => {
			bobs = await newPictureId('bob', OTHER_PICTURE.buffer);
			await put(as('bob', ['org_home'], bobs), OTHER_PICTURE);
			await addMeal('bob', 'org_home', bobs);
			const recipe = await addRecipe('alice', picture);
			await followRecipe('alice', 'org_home', recipe);
			await addMeal('alice', 'org_home', picture);
			await run("DELETE FROM billing_subscriptions WHERE household_id = 'org_home'");
			await run(
				`INSERT INTO household_deletion_requests (household_id, requester_user_id, state,
				 refunded_amount_minor, requested_at, recoverable_until)
				 VALUES ('org_home', 'alice', 'recoverable', 0, ?, ?)`,
				'2026-08-01T00:00:00.000Z',
				'2026-09-01T00:00:00.000Z'
			);
		});

		const expectOnlyAlicesLeft = async () => {
			expect((await bucket.list()).objects.map(({ key }) => key)).toEqual([`pictures/${picture}`]);
			expect((await database.prepare('SELECT id FROM pictures').all()).results).toEqual([
				{ id: picture }
			]);
			expect((await database.prepare('SELECT * FROM household_pictures').all()).results).toEqual(
				[]
			);
		};

		test('deletes the pictures only it used, in the night that purges it', async () => {
			await expect(night()).resolves.toEqual(['org_home']);
			await expectOnlyAlicesLeft();
		});

		test('leaves none behind when the purge takes several nights', async () => {
			let nights = 1;
			while ((await night(1)).length === 0 && nights < 40) nights += 1;
			expect(nights).toBeGreaterThan(1);
			await expectOnlyAlicesLeft();
		});

		test('leaves none behind when the purge has to wait for recipes saved from there', async () => {
			// One more than a single night rewrites.
			for (let count = 0; count < 26; count += 1) await addRecipe('alice', picture);
			await run("UPDATE recipes SET saved_from_household_id = 'org_home'");
			await expect(night()).resolves.toEqual([]);
			expect(
				await database.prepare('SELECT safe_error_code FROM household_deletion_requests').first()
			).toEqual({ safe_error_code: 'purge_waiting' });
			// Its meals wait with it, so their pictures do too.
			expect(await leftInStorage()).toEqual({ rows: 2, objects: 2 });

			await expect(night()).resolves.toEqual(['org_home']);
			await expectOnlyAlicesLeft();
		});
	});

	test('keeps a deleted account’s picture for the household that shows it, without their ID', async () => {
		await followRecipe('alice', 'org_home', await addRecipe('alice', picture));
		await leave('org_home', 'alice');
		await run('DELETE FROM meals WHERE followed_recipe_id IS NOT NULL');
		await run("DELETE FROM recipes WHERE owner_user_id = 'alice'");
		await run("DELETE FROM recipe_versions WHERE owner_user_id = 'alice'");
		await run("DELETE FROM users WHERE workos_user_id = 'alice'");
		expect(await cleanUp()).toBe(0);
		expect(await database.prepare('SELECT owner_user_id FROM pictures').first()).toEqual({
			owner_user_id: null
		});
		expect(await get(as('bob', ['org_home'], picture))).toBe(200);

		await run("DELETE FROM households WHERE household_id = 'org_home'");
		expect(await cleanUp()).toBe(1);
		expect(await leftInStorage()).toEqual({ rows: 0, objects: 0 });
	});
});
