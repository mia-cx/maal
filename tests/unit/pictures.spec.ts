import 'fake-indexeddb/auto';

import Dexie from 'dexie';
import { uuidv7 } from 'uuidv7';
import { afterEach, expect, test, vi } from 'vitest';

import {
	getMaalDatabaseName,
	openMaalDatabase,
	type MaalDatabase
} from '$lib/client/local/database.js';
import { forgetUnfinished, keepUnfinished } from '$lib/client/local/unfinished.js';
import { removeUnusedPictures } from '$lib/client/pictures/store.js';
import { startPictureSync } from '$lib/client/pictures/sync.js';
import {
	bulkResolutions,
	commitPortableImport,
	decodePortableArchive,
	exportPortableArchive,
	planPortableImport
} from '$lib/client/portability/index.js';
import { createRecipeFromEditor } from '$lib/client/recipes/index.js';
import {
	newPictureId,
	pictureAddress,
	pictureType,
	uploadedPictureId,
	withoutJpegMetadata
} from '$lib/domain/pictures.js';
import { createDraftRecipe } from '$lib/menu/recipe-draft.js';
import { recipeImageSrc } from '$lib/menu/recipe-image.js';

const at = '2026-08-21T10:00:00.000Z' as const;
/** The smallest file Maal takes for a WebP: a header and one image chunk with its size. */
const webp = (width: number, height: number) =>
	new Uint8Array([
		...new TextEncoder().encode('RIFF'),
		...[26, 0, 0, 0],
		...new TextEncoder().encode('WEBPVP8 '),
		...[14, 0, 0, 0],
		...[0, 0, 0, 0x9d, 0x01, 0x2a, width % 256, width >> 8, height % 256, height >> 8],
		...[1, 2, 3, 4]
	]);
const PICTURE = webp(8, 8);

const databases: MaalDatabase[] = [];
let stopSync: (() => void) | undefined;

afterEach(async () => {
	stopSync?.();
	stopSync = undefined;
	for (const database of databases.splice(0)) {
		database.close();
		await Dexie.delete(database.name);
	}
});

/** A device with one signed-in person, who has the plan when `plan` is set. `signIn` adds another. */
const openDevice = async (userId: string, { plan = false } = {}) => {
	const database = await openMaalDatabase(`pictures-${crypto.randomUUID()}`);
	databases.push(database);
	return signIn(database, userId, { plan });
};

const signIn = async (database: MaalDatabase, userId: string, { plan = false } = {}) => {
	const profileId = uuidv7();
	await database.profiles.put({
		profileId,
		workosUserId: userId,
		displayName: userId,
		email: `${userId}@example.test`,
		profilePictureUrl: null,
		locale: 'en-US',
		timezone: null,
		pinSalt: null,
		pinVerifier: null,
		lockPolicy: 'none',
		lastUsedAt: at,
		authState: 'authenticated'
	});
	await database.authSlots.put({
		authSlotId: `slot-${userId}`,
		profileId,
		workosUserId: userId,
		sessionState: 'authenticated',
		lastRefreshedAt: null,
		lastVerifiedAt: null,
		nextRetryAt: null,
		retryCount: 0
	});
	await database.memberships.put({
		membershipId: `membership-${userId}`,
		householdId: 'org_family',
		workosUserId: userId,
		roleSlug: 'member',
		permissions: ['recipes:read', 'recipes:write', 'meals:read', 'meals:write'],
		status: 'active',
		directoryManaged: false,
		workosCreatedAt: at,
		lastVerifiedAt: at,
		updatedAt: at,
		detachedAt: null,
		denialCode: null,
		source: 'workos'
	});
	if (plan) {
		await database.billingCapabilities.put({
			householdId: 'org_family',
			state: 'enabled',
			stripeStatus: 'active',
			subscriberUserId: userId,
			stripePriceId: null,
			currentPeriodEnd: '2099-01-01T00:00:00.000Z',
			interruptionStartedAt: null,
			graceUntil: null,
			validUntil: '2099-01-01T00:00:00.000Z',
			cancelAtPeriodEnd: false,
			stale: false,
			source: 'stripe-d1'
		});
	}
	return { database, profileId };
};

const addRecipe = (database: MaalDatabase, ownerUserId: string, image: string) =>
	createRecipeFromEditor(
		database,
		{ authSlotId: `slot-${ownerUserId}`, ownerUserId, originDeviceId: uuidv7(), occurredAt: at },
		{
			title: 'Soup',
			description: null,
			imageUrl: image,
			sourceUrl: null,
			sourceSiteName: null,
			sourceAuthorName: null,
			sourcePublisherName: null,
			sourceIsBasedOnUrl: null,
			prepTimeMinutes: null,
			cookTimeMinutes: null,
			yield: null,
			ingredients: [],
			instructions: []
		}
	);

let addedAt = Date.parse(at);
const addPicture = async (database: MaalDatabase, uploadUserId: string): Promise<string> => {
	const id = await newPictureId(uploadUserId, PICTURE.buffer, (addedAt += 1));
	const blob = new Blob([PICTURE], { type: 'image/webp' });
	await database.pictures.put({ id, blob, createdAt: at, uploadUserId });
	return id;
};

const bytesOf = async (database: MaalDatabase, id: string) => {
	const picture = await database.pictures.get(id);
	return picture && new Uint8Array(await picture.blob.arrayBuffer());
};

const restore = async (blob: Blob, target: Awaited<ReturnType<typeof openDevice>>) => {
	const archive = await decodePortableArchive(blob);
	await commitPortableImport(
		target.database,
		await planPortableImport(target.database, archive, target.profileId)
	);
};

test('a device from before pictures keeps its recipes', async () => {
	const environment = `pictures-${crypto.randomUUID()}`;
	const before = new Dexie(getMaalDatabaseName(environment));
	before.version(1).stores({ meta: '&key', recipes: '&id,ownerUserId,*searchTokens' });
	await before.table('recipes').put({ id: 'soup', imageUrl: 'https://example.test/soup.jpg' });
	before.close();

	const database = await openMaalDatabase(environment);
	databases.push(database);
	expect(await database.recipes.where('imageUrl').startsWith('https:').primaryKeys()).toEqual([
		'soup'
	]);
	expect(await database.pictures.count()).toBe(0);
});

test('a backup restored on an empty device brings the picture back', async () => {
	const source = await openDevice('user_alice');
	const id = await addPicture(source.database, 'user_alice');
	await addRecipe(source.database, 'user_alice', pictureAddress(id));
	const backup = await exportPortableArchive(source.database, source.profileId);

	const target = await openDevice('user_alice');
	await restore(backup, target);

	const [recipe] = await target.database.recipes.toArray();
	expect(recipe?.imageUrl).toBe(pictureAddress(id));
	expect(await bytesOf(target.database, id)).toEqual(PICTURE);
});

test('someone else’s backup brings a picture of the importer’s own', async () => {
	const source = await openDevice('user_alice');
	const id = await addPicture(source.database, 'user_alice');
	await addRecipe(source.database, 'user_alice', pictureAddress(id));
	const backup = await exportPortableArchive(source.database, source.profileId);

	const target = await openDevice('user_bob');
	await restore(backup, target);

	const [recipe] = await target.database.recipes.toArray();
	const [version] = await target.database.recipeVersions.toArray();
	const copy = uploadedPictureId(recipe?.imageUrl)!;
	expect(copy).not.toBe(id);
	expect(version?.recipe).toMatchObject({ imageUrl: pictureAddress(copy) });
	expect(await bytesOf(target.database, copy)).toEqual(PICTURE);
	expect(await target.database.pictures.count()).toBe(1);
});

test('a restore on a shared device leaves someone else’s picture theirs', async () => {
	const phone = await openDevice('user_alice');
	const id = await addPicture(phone.database, 'user_alice');
	await addRecipe(phone.database, 'user_alice', pictureAddress(id));
	const backup = await exportPortableArchive(phone.database, phone.profileId);

	// Alice's recipe is on the tablet already, and its picture is not.
	const { database } = await openDevice('user_alice');
	const [recipe] = await phone.database.recipes.toArray();
	await database.recipes.put(recipe!);
	const bob = await signIn(database, 'user_bob');
	await restore(backup, bob);

	expect(await uploadUserOf(database, id)).toBe('user_alice');
	const copy = (await database.recipes.where({ ownerUserId: 'user_bob' }).first())?.imageUrl;
	expect(copy).not.toBe(pictureAddress(id));
	expect(await uploadUserOf(database, uploadedPictureId(copy)!)).toBe('user_bob');
});

test('a backup that names a picture without its file shows it only to its owner', async () => {
	const phone = await openDevice('user_carol');
	const id = await newPictureId('user_alice', PICTURE.buffer);
	await addRecipe(phone.database, 'user_carol', pictureAddress(id));
	const backup = await exportPortableArchive(phone.database, phone.profileId);

	const alice = await openDevice('user_alice');
	const blob = new Blob([PICTURE], { type: 'image/webp' });
	await alice.database.pictures.put({ id, blob, createdAt: at });
	const bob = await signIn(alice.database, 'user_bob');
	await restore(backup, alice);
	await restore(backup, bob);
	const imageOf = async (ownerUserId: string) =>
		(await alice.database.recipes.where({ ownerUserId }).first())?.imageUrl;
	expect(await imageOf('user_alice')).toBe(pictureAddress(id));
	expect(await imageOf('user_bob')).toBeNull();
});

test('a backup cannot put another file under the ID of someone’s picture', async () => {
	const mallory = await openDevice('user_mallory');
	const id = await newPictureId('user_alice', PICTURE.buffer);
	await addRecipe(mallory.database, 'user_mallory', pictureAddress(id));
	const forged = new Blob([PICTURE.with(-1, 9)], { type: 'image/webp' });
	await mallory.database.pictures.put({ id, blob: forged, createdAt: at });
	const backup = await exportPortableArchive(mallory.database, mallory.profileId);

	const { database, profileId } = await openDevice('user_alice');
	await addRecipe(database, 'user_alice', pictureAddress(id));
	await restore(backup, { database, profileId });
	expect(await database.pictures.get(id)).toBeUndefined();
	const pictures = await database.pictures.toArray();
	expect(pictures).toHaveLength(1);
});

test('an export says how many pictures are not on this device', async () => {
	const { database, profileId } = await openDevice('user_alice');
	await addRecipe(database, 'user_alice', pictureAddress(uuidv7()));
	const onPicturesLeftOut = vi.fn();
	await exportPortableArchive(database, profileId, { onPicturesLeftOut });
	expect(onPicturesLeftOut).toHaveBeenCalledExactlyOnceWith(1);
});

test('a picture leaves the device once no recipe uses it', async () => {
	const { database } = await openDevice('user_alice');
	const used = await addPicture(database, 'user_alice');
	const unused = await addPicture(database, 'user_alice');
	const unfinished = await addPicture(database, 'user_alice');
	await addRecipe(database, 'user_alice', pictureAddress(used));
	// Someone left this recipe open to look at the plans.
	const owner = { profileId: 'profile', householdId: 'household' };
	await keepUnfinished(database, owner, 'recipe', {
		recipe: { ...createDraftRecipe(uuidv7, 'Leek pie'), image: pictureAddress(unfinished) },
		picture: 'chosen'
	});
	await removeUnusedPictures(database);
	const kept = async () => (await database.pictures.toCollection().primaryKeys()).toSorted();
	expect(await kept()).toEqual([used, unfinished].toSorted());
	expect(await database.pictures.get(unused)).toBeUndefined();

	// They are back, days after they chose it, and the recipe is only in the editor now.
	await forgetUnfinished(database, owner, 'recipe');
	await removeUnusedPictures(database);
	expect(await kept()).toEqual([used, unfinished].toSorted());
});

test('without the plan nothing is requested', async () => {
	const { database } = await openDevice('user_alice');
	const id = await addPicture(database, 'user_alice');
	await addRecipe(database, 'user_alice', pictureAddress(id));
	await addRecipe(database, 'user_alice', pictureAddress(uuidv7()));
	const fetcher = vi.fn<typeof fetch>();
	stopSync = startPictureSync(database, fetcher);
	await new Promise((resolve) => setTimeout(resolve, 100));
	expect(fetcher).not.toHaveBeenCalled();
});

const uploadUserOf = async (database: MaalDatabase, id: string) =>
	(await database.pictures.get(id))?.uploadUserId;

test('someone’s own picture uploads whatever their role in the household', async () => {
	const { database } = await openDevice('user_alice', { plan: true });
	await database.memberships.update('membership-user_alice', { permissions: ['meals:read'] });
	const id = await addPicture(database, 'user_alice');
	await addRecipe(database, 'user_alice', pictureAddress(id));
	stopSync = startPictureSync(database, async () => new Response(null, { status: 204 }));
	await vi.waitFor(async () => expect(await uploadUserOf(database, id)).toBeUndefined());
});

test('another tab takes over when the uploading one closes before it is done', async () => {
	const { database } = await openDevice('user_alice', { plan: true });
	const id = await addPicture(database, 'user_alice');
	await addRecipe(database, 'user_alice', pictureAddress(id));
	const unfinished = Promise.withResolvers<Response>();
	const firstTab = vi.fn<typeof fetch>(() => unfinished.promise);
	const closeFirstTab = startPictureSync(database, firstTab);
	await vi.waitFor(() => expect(firstTab).toHaveBeenCalled());

	const secondTab = vi.fn<typeof fetch>(async () => new Response(null, { status: 204 }));
	stopSync = startPictureSync(database, secondTab);
	await new Promise((resolve) => setTimeout(resolve, 100));
	expect(secondTab).not.toHaveBeenCalled();
	closeFirstTab();
	unfinished.reject(new Error('The tab closed.'));
	await vi.waitFor(async () => expect(await uploadUserOf(database, id)).toBeUndefined());
});

test('with the plan a picture reaches another device', async () => {
	const server = new Map<string, Uint8Array<ArrayBuffer>>();
	const fetcher: typeof fetch = async (input, init) => {
		const id = String(input).split('/').at(-1)!;
		if (init?.method === 'PUT') {
			server.set(id, new Uint8Array(await (init.body as Blob).arrayBuffer()));
			return new Response(null, { status: 204 });
		}
		const bytes = server.get(id);
		return bytes ? new Response(bytes) : new Response(null, { status: 404 });
	};
	const phone = await openDevice('user_alice', { plan: true });
	const id = await addPicture(phone.database, 'user_alice');
	stopSync = startPictureSync(phone.database, fetcher);
	// The recipe is saved after the photo was picked, and only then does the picture upload.
	expect(server.size).toBe(0);
	await addRecipe(phone.database, 'user_alice', pictureAddress(id));
	await vi.waitFor(async () =>
		expect((await phone.database.pictures.get(id))?.uploadUserId).toBeUndefined()
	);
	stopSync();

	const laptop = await openDevice('user_alice', { plan: true });
	await addRecipe(laptop.database, 'user_alice', pictureAddress(id));
	stopSync = startPictureSync(laptop.database, fetcher);
	await vi.waitFor(async () => expect(await bytesOf(laptop.database, id)).toEqual(PICTURE));
});

test('a restore brings the picture of an older version that is here without it', async () => {
	const { database, profileId } = await openDevice('user_alice');
	const id = await addPicture(database, 'user_alice');
	await addRecipe(database, 'user_alice', pictureAddress(id));
	const backup = await exportPortableArchive(database, profileId);
	// The recipe changed since, so the restore keeps this one, and only its old version shows the picture.
	await database.recipes.toCollection().modify({ title: 'Better soup', imageUrl: null });
	await database.pictures.clear();

	const archive = await decodePortableArchive(backup);
	const { collisions } = await planPortableImport(database, archive, profileId);
	const keepLocal = bulkResolutions(collisions, 'keep-local');
	await commitPortableImport(
		database,
		await planPortableImport(database, archive, profileId, keepLocal)
	);
	expect((await database.recipes.toArray()).map(({ title }) => title)).toEqual(['Better soup']);
	expect(await bytesOf(database, id)).toEqual(PICTURE);
});

/** The parts of a JPEG that matter here: its markers and size, with one byte of image data. */
const jpegOf = (width: number, height: number, ...beforeEnd: number[]) =>
	new Uint8Array([
		...[0xff, 0xd8, 0xff, 0xc0, 0, 8, 8, height >> 8, height % 256, width >> 8, width % 256, 0],
		...[0xff, 0xda, 0, 3, 0, 1, 0xff, 0, 0xff, 0xd0, 2],
		...beforeEnd,
		...[0xff, 0xd9]
	]);
const jpeg = (...beforeEnd: number[]) => jpegOf(8, 8, ...beforeEnd);

test.each([
	['WebP', 'image/webp', webp],
	['JPEG', 'image/jpeg', jpegOf]
] as const)('a %s is refused above 1,600 px on a side', (_name, type, picture) => {
	expect(pictureType(picture(1600, 1200))).toBe(type);
	expect(pictureType(picture(1601, 8))).toBeNull();
	expect(pictureType(picture(8, 16000))).toBeNull();
});

test('a JPEG is refused with anything but the image in it, also after its image data', () => {
	const exif = [0xff, 0xe1, 0, 4, 1, 2];
	const withTrailer = new Uint8Array([...jpeg(), ...new TextEncoder().encode('GPS 52.3676N')]);
	expect(pictureType(jpeg())).toBe('image/jpeg');
	for (const photo of [jpeg(...exif), withTrailer]) {
		expect(pictureType(photo)).toBeNull();
		expect(withoutJpegMetadata(photo)).toEqual(jpeg());
	}
});

test('an upload has no address a page could load', () => {
	expect(recipeImageSrc(pictureAddress(uuidv7()))).toBeUndefined();
});
