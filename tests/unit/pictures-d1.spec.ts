import { Miniflare } from 'miniflare';
import { uuidv7 } from 'uuidv7';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';

import { pictureAddress } from '$lib/domain/pictures.js';
import { HouseholdAdministrationRepository } from '$lib/server/household-administration/repository.js';
import { getPicture, putPicture } from '$lib/server/pictures/http.js';
import { deleteUnusedPictures } from '$lib/server/pictures/store.js';

import { applyD1Migrations, readD1MigrationFiles } from './d1-test-migrations.js';

const NOW = '2026-08-22T12:00:00.000Z';
const A_MONTH_LATER = '2026-09-21T12:00:00.000Z';
const PERMISSIONS = ['recipes:read', 'recipes:write', 'meals:read', 'meals:write'] as const;

/** The smallest file the server takes for a WebP: a header and one image chunk. */
const webp = (...pixels: number[]): Uint8Array<ArrayBuffer> => {
	const bytes = new Uint8Array(20 + pixels.length);
	const view = new DataView(bytes.buffer);
	bytes.set(new TextEncoder().encode('RIFF----WEBPVP8 '));
	view.setUint32(4, bytes.byteLength - 8, true);
	view.setUint32(16, pixels.length, true);
	bytes.set(pixels, 20);
	return bytes;
};
const PICTURE = webp(1, 2, 3, 4);

let miniflare: Miniflare;
let database: D1Database;
let bucket: R2Bucket;

beforeEach(async () => {
	miniflare = new Miniflare({
		modules: true,
		script: 'export default { fetch() { return new Response("ok") } }',
		compatibilityDate: '2026-07-15',
		compatibilityFlags: ['nodejs_compat'],
		d1Databases: ['DB'],
		r2Buckets: ['IMAGES']
	});
	database = await miniflare.getD1Database('DB');
	bucket = (await miniflare.getR2Bucket('IMAGES')) as unknown as R2Bucket;
	await applyD1Migrations(database, await readD1MigrationFiles());
});

afterEach(async () => {
	await miniflare.dispose();
});

const run = (sql: string, ...values: (string | null)[]) =>
	database
		.prepare(sql)
		.bind(...values)
		.run();

const addHousehold = async (householdId: string, members: readonly string[], plan = 'active') => {
	await run('INSERT INTO households (household_id) VALUES (?)', householdId);
	await run(
		`INSERT INTO billing_subscriptions (household_id, stripe_customer_id, stripe_subscription_id,
		 stripe_price_id, status, current_period_end) VALUES (?1, ?1, ?1, 'price', ?2, ?3)`,
		householdId,
		plan,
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
			JSON.stringify(PERMISSIONS),
			NOW,
			NOW
		);
	}
};

/** One person's request, with the households WorkOS says they are in now. */
const as = (userId: string, householdIds: readonly string[], id: string) => ({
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
			permissions: PERMISSIONS
		}))
	}
});

const upload = (body: Uint8Array<ArrayBuffer> = PICTURE) =>
	new Request('https://maal.is/picture', {
		method: 'PUT',
		headers: { 'content-length': String(body.byteLength) },
		body
	});

const addRecipe = async (ownerUserId: string, picture: string): Promise<string> => {
	const id = uuidv7();
	const imageUrl = pictureAddress(picture);
	await run(
		"INSERT INTO recipes (id, owner_user_id, title, image_url) VALUES (?, ?, 'Soup', ?)",
		id,
		ownerUserId,
		imageUrl
	);
	await run(
		`INSERT INTO recipe_versions (id, owner_user_id, recipe_id, effective_at, recipe)
		 VALUES (?, ?, ?, ?, ?)`,
		uuidv7(),
		ownerUserId,
		id,
		NOW,
		JSON.stringify({ imageUrl })
	);
	return id;
};

const addMealCopy = (householdId: string, picture: string) =>
	run(
		"INSERT INTO meals (id, household_id, title, image_url) VALUES (?, ?, 'Soup', ?)",
		uuidv7(),
		householdId,
		pictureAddress(picture)
	);

const leftInStorage = async () => ({
	rows: (await database.prepare('SELECT id FROM pictures').all()).results.length,
	objects: (await bucket.list()).objects.length
});

describe('who can fetch an uploaded picture', () => {
	let picture: string;
	let recipe: string;

	beforeEach(async () => {
		picture = uuidv7();
		await addHousehold('org_home', ['alice', 'bob']);
		await addHousehold('org_other', ['mallory']);
		const response = await putPicture(as('alice', ['org_home'], picture), upload());
		expect(response.status).toBe(204);
		recipe = await addRecipe('alice', picture);
	});

	test('its owner gets the same bytes back', async () => {
		const response = await getPicture(as('alice', ['org_home'], picture));
		expect(response.status).toBe(200);
		expect(response.headers.get('content-type')).toBe('image/webp');
		expect(new Uint8Array(await response.arrayBuffer())).toEqual(PICTURE);
	});

	test('a household member gets it once a meal there follows the recipe', async () => {
		const request = as('bob', ['org_home'], picture);
		expect((await getPicture(request)).status).toBe(404);
		await run(
			'INSERT INTO meals (id, household_id, followed_recipe_id) VALUES (?, ?, ?)',
			uuidv7(),
			'org_home',
			recipe
		);
		expect((await getPicture(request)).status).toBe(200);
	});

	test('someone outside the household never does, even when their own records name it', async () => {
		await addMealCopy('org_home', picture);
		const request = as('mallory', ['org_other'], picture);
		expect((await getPicture(request)).status).toBe(404);
		await addRecipe('mallory', picture);
		await addMealCopy('org_other', picture);
		expect((await getPicture(request)).status).toBe(404);
		// Nor can they replace it.
		expect((await putPicture(request, upload(webp(9, 9)))).status).toBe(409);
		const response = await getPicture(as('alice', ['org_home'], picture));
		expect(new Uint8Array(await response.arrayBuffer())).toEqual(PICTURE);
	});

	test('a household keeps it in its meals after the owner left, and the person who left another does not', async () => {
		await addMealCopy('org_home', picture);
		const administration = new HouseholdAdministrationRepository(database);
		await administration.markMembershipRevoked('org_home:alice', NOW);
		expect((await getPicture(as('bob', ['org_home'], picture))).status).toBe(200);

		await administration.markMembershipRevoked('org_home:bob', NOW);
		expect((await getPicture(as('bob', [], picture))).status).toBe(404);
	});

	test('a household also sees one that uploads only after its owner left', async () => {
		const late = uuidv7();
		await addRecipe('alice', late);
		await addMealCopy('org_home', late);
		await addHousehold('org_new', ['alice']);
		await new HouseholdAdministrationRepository(database).markMembershipRevoked(
			'org_home:alice',
			NOW
		);
		expect((await getPicture(as('bob', ['org_home'], late))).status).toBe(404);
		expect((await putPicture(as('alice', ['org_new'], late), upload())).status).toBe(204);
		expect((await getPicture(as('bob', ['org_home'], late))).status).toBe(200);
	});

	test('its owner cannot replace it with another one', async () => {
		const request = as('alice', ['org_home'], picture);
		expect((await putPicture(request, upload(webp(9, 9)))).status).toBe(204);
		const response = await getPicture(request);
		expect(new Uint8Array(await response.arrayBuffer())).toEqual(PICTURE);
	});

	test('nobody uploads or fetches without the plan', async () => {
		await run("UPDATE billing_subscriptions SET status = 'canceled'");
		await addMealCopy('org_home', picture);
		const denied = { _tag: 'SyncCapabilityDenied' };
		await expect(getPicture(as('alice', ['org_home'], picture))).rejects.toMatchObject(denied);
		await expect(putPicture(as('alice', ['org_home'], uuidv7()), upload())).rejects.toMatchObject(
			denied
		);
		expect((await getPicture(as('bob', ['org_home'], picture))).status).toBe(404);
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

describe('the nightly cleanup', () => {
	const cleanUp = () => deleteUnusedPictures({ database, bucket }, A_MONTH_LATER);
	let picture: string;

	beforeEach(async () => {
		picture = uuidv7();
		await addHousehold('org_home', ['alice', 'bob']);
		await putPicture(as('alice', ['org_home'], picture), upload());
	});

	test('deletes a picture only after its recipe, versions, and meal copies are gone', async () => {
		await addRecipe('alice', picture);
		await addMealCopy('org_home', picture);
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
		let during: Response | undefined;
		const uploadsFirst = {
			delete: async (keys: string[]) => {
				during = await putPicture(request, upload());
				await bucket.delete(keys);
			}
		} as unknown as R2Bucket;
		await deleteUnusedPictures({ database, bucket: uploadsFirst }, A_MONTH_LATER);
		// The device tries again later.
		expect(during?.status).toBe(503);
		expect((await putPicture(request, upload())).status).toBe(204);
		expect((await getPicture(request)).status).toBe(200);
	});

	test('finishes what an interrupted run began', async () => {
		const failing = { delete: () => Promise.reject(new Error('R2 is down')) } as never;
		await expect(
			deleteUnusedPictures({ database, bucket: failing }, A_MONTH_LATER)
		).rejects.toThrow('R2 is down');
		expect(await cleanUp()).toBe(1);
		expect(await leftInStorage()).toEqual({ rows: 0, objects: 0 });
	});

	test('keeps a deleted account’s picture for the household that shows it, without their ID', async () => {
		await addMealCopy('org_home', picture);
		await new HouseholdAdministrationRepository(database).markMembershipRevoked(
			'org_home:alice',
			NOW
		);
		await run("DELETE FROM users WHERE workos_user_id = 'alice'");
		expect(await cleanUp()).toBe(0);
		expect(await database.prepare('SELECT owner_user_id FROM pictures').first()).toEqual({
			owner_user_id: null
		});
		expect((await getPicture(as('bob', ['org_home'], picture))).status).toBe(200);

		await run("DELETE FROM households WHERE household_id = 'org_home'");
		expect(await cleanUp()).toBe(1);
		expect(await leftInStorage()).toEqual({ rows: 0, objects: 0 });
	});
});
