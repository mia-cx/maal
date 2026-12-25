import { uuidv7 } from 'uuidv7';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';

import { getBrowserDatabase } from '$lib/client/local/browser.js';
import type { MaalDatabase } from '$lib/client/local/database.js';
import { createRecipeFromEditor, readRecipeLibrary } from '$lib/client/recipes/index.js';
import { drawings } from '$lib/menu/recipe-image.js';
import MenuPage from '../../src/routes/(app)/menu/+page.svelte';
import '../../src/routes/layout.css';

/** The menu as someone uses it, on the real local database, with photos that are ready on demand. */
const ownerUserId = 'user_alice';
const profileId = 'profile-alice';
const drawing = drawings[0]!;
let database: MaalDatabase;
let finishPhoto: () => void;

beforeEach(async () => {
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
	finishPhoto = ready.resolve;
	vi.spyOn(globalThis, 'createImageBitmap').mockImplementation((async (file: Blob) => {
		await ready.promise;
		return read(file);
	}) as typeof read);
	await render(MenuPage);
});

afterEach(async () => {
	vi.restoreAllMocks();
	await Promise.all(
		[database.recipes, database.recipeVersions, database.pictures, database.outbox].map((table) =>
			table.clear()
		)
	);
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

let photoHeight = 8;
const pickPhoto = async (contents?: string) => {
	const canvas = new OffscreenCanvas(8, (photoHeight += 1));
	canvas.getContext('2d')!.fillRect(0, 0, 8, 8);
	const photo = contents ?? (await canvas.convertToBlob({ type: 'image/png' }));
	const input = document.querySelector<HTMLInputElement>('input[type=file][accept="image/*"]')!;
	await userEvent.upload(input, new File([photo], 'soup.png', { type: 'image/png' }));
	await vi.waitFor(() => expect(createImageBitmap).toHaveBeenCalled());
};

const stored = async (name: string) =>
	(await readRecipeLibrary(database, ownerUserId)).active.find((recipe) => recipe.title === name);

/** Lets the photo finish, with time for a change that should not happen. */
const finishPhotoAndSettle = async () => {
	finishPhoto();
	await vi.waitFor(async () => expect(await database.pictures.count()).toBe(1));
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
		() => page.getByLabelText('Image URL').fill('https://example.test/soup.jpg'),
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
	await choose();
	await save();

	finishPhoto();
	await vi.waitFor(async () => expect(await database.pictures.count()).toBe(2));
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

test('a photo that turns out unusable after the save says so', async () => {
	await open('Soup');
	await title.fill('Tomato soup');
	await pickPhoto('not a photo');
	await save();
	finishPhoto();
	await expect.element(page.getByRole('alert')).toHaveTextContent(/can't read this file/);
	expect(await stored('Tomato soup')).toMatchObject({ imageUrl: null });
});
