import Dexie from 'dexie';
import { uuidv7 } from 'uuidv7';
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';

import { clearBrowserDatabasePromises, getBrowserDatabase } from '$lib/client/local/browser.js';
import type { MaalDatabase } from '$lib/client/local/database.js';
import { removeProfileFromDevice } from '$lib/client/local/profiles.js';
import { createRecipeFromEditor, readRecipeLibrary } from '$lib/client/recipes/index.js';
import { attachWaitingPhotos, saveWithPicture } from '$lib/client/recipes/save-with-picture.js';
import { WAITING_PHOTO_PREFIX } from '$lib/client/pictures/store.js';
import { drawingNames } from '$lib/menu/drawing-names.js';
import { drawingImage } from '$lib/menu/recipe-image.js';
import MenuPage from '../../src/routes/(app)/menu/+page.svelte';
import '../../src/routes/layout.css';

/** The menu as someone uses it, on the real local database, with photos that are ready on demand. */
const ownerUserId = 'user_alice';
const profileId = 'profile-alice';
const drawing = { name: drawingNames.pasta(), image: drawingImage('pasta') };
let database: MaalDatabase;
let finishPhoto: () => void;

beforeEach(async () => {
	// Other test files share the default database, so each test here gets one of its own.
	vi.stubEnv('VITE_MAAL_DATABASE_ENVIRONMENT', `photo-save-${crypto.randomUUID()}`);
	clearBrowserDatabasePromises();
	database = await getBrowserDatabase();
	await database.profiles.put({
		profileId,
		workosUserId: ownerUserId,
		displayName: 'Alice',
		email: 'alice@example.test',
		profilePictureUrl: null,
		locale: 'en-US',
		timezone: null,
		pinSalt: null,
		pinVerifier: null,
		lockPolicy: 'none',
		lastUsedAt: '2026-08-21T10:00:00.000Z',
		authState: 'reauthRequired'
	});
	await database.uiState.put({ key: 'activeProfileId', value: profileId });
	for (const title of ['Soup', 'Stew']) {
		await createRecipeFromEditor(
			database,
			{ authSlotId: `signed-out:${profileId}`, ownerUserId, originDeviceId: uuidv7() },
			{
				title,
				description: null,
				imageUrl: null,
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
	}
	const read = globalThis.createImageBitmap;
	const ready = Promise.withResolvers<void>();
	expect(database.name).toContain('photo-save-');
	finishPhoto = ready.resolve;
	vi.spyOn(globalThis, 'createImageBitmap').mockImplementation((async (file: Blob) => {
		await ready.promise;
		return read(file);
	}) as typeof read);
	await render(MenuPage);
});

afterEach(async () => {
	vi.restoreAllMocks();
	vi.unstubAllEnvs();
	clearBrowserDatabasePromises();
	database.close();
	await Dexie.delete(database.name);
});

const open = (title: string) => page.getByRole('button', { name: `Open ${title}` }).click();
const title = page.getByLabelText('Title', { exact: true });
const close = async () => {
	await userEvent.keyboard('{Escape}');
	await expect.element(title).not.toBeInTheDocument();
};

/** Saves, and waits until the editor closed: a save never waits for a photo. */
const save = async () => {
	await page.getByRole('button', { name: 'Save recipe' }).click();
	await expect.element(title).not.toBeInTheDocument();
};

const openPicker = async () => {
	const change = page.getByRole('button', { name: 'Change picture' });
	// The editor draws one frame after its overlay.
	await expect.element(change).toBeVisible();
	if (change.element().getAttribute('aria-expanded') === 'false') await change.click();
};

let photoHeight = 8;
const pickPhoto = async (contents?: string) => {
	await openPicker();
	const canvas = new OffscreenCanvas(8, (photoHeight += 1));
	canvas.getContext('2d')!.fillRect(0, 0, 8, 8);
	const photo = contents ?? (await canvas.convertToBlob({ type: 'image/png' }));
	const input = document.querySelector<HTMLInputElement>('input[type=file][accept="image/*"]')!;
	await userEvent.upload(input, new File([photo], 'soup.png', { type: 'image/png' }));
	await expect.poll(() => createImageBitmap).toHaveBeenCalled();
};

const stored = async (name: string) =>
	(await readRecipeLibrary(database, ownerUserId)).active.find((recipe) => recipe.title === name);

/** Lets the photo finish, with time for a change that should not happen. */
const finishPhotoAndSettle = async () => {
	finishPhoto();
	await expect.poll(() => database.pictures.count()).toBe(1);
	await new Promise((resolve) => setTimeout(resolve, 200));
};

test('a photo follows its recipe, and leaves what was saved after it alone', async () => {
	await open('Soup');
	await title.fill('Tomato soup');
	await pickPhoto();
	await save();
	expect(await stored('Tomato soup')).toMatchObject({ imageUrl: null });

	await open('Tomato soup');
	await title.fill('Roasted tomato soup');
	await save();
	finishPhoto();
	await expect
		.poll(async () => (await stored('Roasted tomato soup'))?.imageUrl)
		.toMatch(/^maal-image:/);
	expect(await stored('Tomato soup')).toBeUndefined();
	expect(await stored('Stew')).toMatchObject({ imageUrl: null });
});

test('a photo reaches a new recipe that was saved before it was ready', async () => {
	await page.getByRole('button', { name: 'Add recipe' }).click();
	await title.fill('Leek pie');
	await pickPhoto();
	await save();
	finishPhoto();
	await expect.poll(async () => (await stored('Leek pie'))?.imageUrl).toMatch(/^maal-image:/);
});

test('saving other changes while a photo lands keeps the photo', async () => {
	await open('Soup');
	await pickPhoto();
	await save();
	await open('Soup');
	finishPhoto();
	await expect.poll(async () => (await stored('Soup'))?.imageUrl).toMatch(/^maal-image:/);
	await title.fill('Better soup');
	await save();
	expect((await stored('Better soup'))?.imageUrl).toMatch(/^maal-image:/);
});

test.each([
	['a drawing', () => page.getByRole('button', { name: drawing.name }).click(), drawing.image],
	[
		'a link',
		() => page.getByLabelText('Picture link').fill('https://example.test/soup.jpg'),
		'https://example.test/soup.jpg'
	],
	[
		'no picture',
		async () => {
			await page.getByRole('button', { name: drawing.name }).click();
			await page.getByRole('button', { name: 'Remove picture' }).click();
		},
		null
	]
])('choosing %s cancels a photo that is not ready', async (_what, choose, imageUrl) => {
	// Before the first save.
	await open('Soup');
	await pickPhoto();
	await choose();
	await save();
	// And in the editor opened again after a save.
	await open('Stew');
	await pickPhoto();
	await save();
	await open('Stew');
	await openPicker();
	await choose();
	await save();

	finishPhoto();
	await expect.poll(() => database.pictures.count()).toBe(2);
	await new Promise((resolve) => setTimeout(resolve, 200));
	expect(await stored('Soup')).toMatchObject({ imageUrl });
	expect(await stored('Stew')).toMatchObject({ imageUrl });
});

test('a photo for a recipe that was closed without saving lands nowhere', async () => {
	await open('Soup');
	await pickPhoto();
	await close();
	await open('Stew');
	await finishPhotoAndSettle();
	await save();
	expect(await stored('Soup')).toMatchObject({ imageUrl: null });
	expect(await stored('Stew')).toMatchObject({ imageUrl: null });
});

const keptPhotos = () => database.meta.where('key').startsWith('recipeWaitingForPhoto:').count();

test('a photo survives a tab that closes before it is ready', async () => {
	await open('Soup');
	await pickPhoto();
	await save();
	// The closed tab never finishes it, and the next start finds the file.
	expect(await keptPhotos()).toBe(1);
	vi.restoreAllMocks();
	await attachWaitingPhotos(database);
	expect((await stored('Soup'))?.imageUrl).toMatch(/^maal-image:/);
	expect(await keptPhotos()).toBe(0);
});

test('a save that fails leaves the photo chosen before it alone', async () => {
	await open('Soup');
	await pickPhoto();
	await save();
	const recipeId = (await stored('Soup'))!.id;
	const failed = saveWithPicture(database, {
		recipeId,
		picture: 'chosen',
		save: () => Promise.reject(new Error('The device is full.')),
		onfailed: vi.fn()
	});
	await expect(failed).rejects.toThrow('The device is full.');
	finishPhoto();
	await expect.poll(async () => (await stored('Soup'))?.imageUrl).toMatch(/^maal-image:/);
});

test('a photo that gets ready during a later save does not replace the new choice', async () => {
	await open('Soup');
	await pickPhoto();
	await save();
	const recipe = (await stored('Soup'))!;
	await saveWithPicture(database, {
		recipeId: recipe.id,
		picture: 'chosen',
		save: async () => {
			await finishPhotoAndSettle();
			return { recipe };
		},
		onfailed: vi.fn()
	});
	await new Promise((resolve) => setTimeout(resolve, 200));
	expect(await stored('Soup')).toMatchObject({ imageUrl: null });
	expect(await keptPhotos()).toBe(0);
});

test('a photo that is not ready leaves the device with its profile', async () => {
	await open('Soup');
	await pickPhoto();
	await save();
	await removeProfileFromDevice(database, profileId);
	expect(await keptPhotos()).toBe(0);
	await finishPhotoAndSettle();
	expect(await database.recipes.count()).toBe(0);
});

test('a photo that turns out unusable after the save says so', async () => {
	// `hooks.client.ts` sends these to Sentry, and someone can solve this one by choosing another photo.
	const reported = vi.fn();
	window.addEventListener('unhandledrejection', reported);
	onTestFinished(() => window.removeEventListener('unhandledrejection', reported));
	await open('Soup');
	await title.fill('Tomato soup');
	await pickPhoto('not a photo');
	await save();
	finishPhoto();
	await expect
		.element(page.getByRole('alert'))
		.toHaveTextContent(/“Tomato soup” was saved without its photo\. Maal can't read this file/);
	expect(await stored('Tomato soup')).toMatchObject({ imageUrl: null });
	expect(await keptPhotos()).toBe(0);
	expect(reported).not.toHaveBeenCalled();
});

test('a full device keeps the recipe and says why its photo is missing', async () => {
	await open('Soup');
	await title.fill('Tomato soup');
	await pickPhoto();
	const put = database.meta.put.bind(database.meta);
	vi.spyOn(database.meta, 'put').mockImplementation((record) =>
		record.key.startsWith(WAITING_PHOTO_PREFIX)
			? Dexie.Promise.reject(new DOMException('For developers.', 'QuotaExceededError'))
			: put(record)
	);
	await save();
	await expect
		.element(page.getByRole('alert'))
		.toHaveTextContent('“Tomato soup” was saved without its photo, because this device is full.');
	expect(await stored('Tomato soup')).toMatchObject({ imageUrl: null });
});
