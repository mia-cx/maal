import Dexie from 'dexie';
import { uuidv7 } from 'uuidv7';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';

import { getBrowserDatabase } from '$lib/client/local/browser.js';
import { openMaalDatabase, type MaalDatabase } from '$lib/client/local/database.js';
import { savePicture } from '$lib/client/pictures/store.js';
import MealPlate from '$lib/components/dashboard/meal-plate.svelte';
import ScheduleDashboard from '$lib/components/dashboard/schedule-dashboard.svelte';
import { dateKey } from '$lib/components/dashboard/schedule-date.js';
import { pictureAddress, uploadedPictureId } from '$lib/domain/pictures.js';
import { answerPhoto, PHOTO_CACHE } from '$lib/pwa/photo-cache.js';
import '../../src/routes/layout.css';

let database: MaalDatabase;

beforeEach(async () => {
	database = await openMaalDatabase(`pictures-${crypto.randomUUID()}`);
});

afterEach(async () => {
	vi.useRealTimers();
	vi.restoreAllMocks();
	database.close();
	await Dexie.delete(database.name);
	await caches.delete(PHOTO_CACHE);
});

/** A photo as a phone writes it: a JPEG with an EXIF segment that holds where it was taken. */
const phonePhoto = async (width: number, height: number): Promise<Blob> => {
	const canvas = new OffscreenCanvas(width, height);
	const context = canvas.getContext('2d')!;
	context.fillStyle = 'tomato';
	context.fillRect(0, 0, width, height);
	const jpeg = new Uint8Array(
		await (await canvas.convertToBlob({ type: 'image/jpeg' })).arrayBuffer()
	);
	const exif = new TextEncoder().encode('Exif\0\0GPS 52.3676N 4.9041E');
	const segment = new Uint8Array([0xff, 0xe1, 0, exif.length + 2, ...exif]);
	return new Blob([jpeg.slice(0, 2), segment, jpeg.slice(2)], { type: 'image/jpeg' });
};

test('stores a photo smaller and without its location', async () => {
	const photo = await phonePhoto(4000, 3000);
	expect(await photo.text()).toContain('GPS 52.3676N');

	const address = await savePicture(database, photo, 'user_alice');

	const stored = await database.pictures.get(uploadedPictureId(address)!);
	expect(stored?.blob.type).toBe('image/webp');
	expect(await stored!.blob.text()).not.toMatch(/GPS|Exif|EXIF/);
	const { width, height } = await createImageBitmap(stored!.blob);
	expect({ width, height }).toEqual({ width: 1600, height: 1200 });
});

test('refuses a file that is not a photo and stores nothing', async () => {
	const file = new File(['not a photo'], 'soup.jpg', { type: 'image/jpeg' });
	await expect(savePicture(database, file, 'user_alice')).rejects.toThrow(/can't read this file/);
	expect(await database.pictures.count()).toBe(0);
});

test('refuses a photo over 50 MB before reading it', async () => {
	const read = vi.spyOn(globalThis, 'createImageBitmap');
	const file = new File([new Uint8Array(50_000_001)], 'soup.jpg', { type: 'image/jpeg' });
	await expect(savePicture(database, file, 'user_alice')).rejects.toThrow(/too large/);
	expect(read).not.toHaveBeenCalled();
});

test('a photo leaves memory once nothing on screen shows it', async () => {
	const id = uuidv7();
	const shared = await getBrowserDatabase();
	await shared.pictures.put({
		id,
		blob: await phonePhoto(8, 8),
		createdAt: '2026-08-21T10:00:00.000Z'
	});
	const revoke = vi.spyOn(URL, 'revokeObjectURL');
	const image = pictureAddress(id);
	const first = await render(MealPlate, { image });
	await expect.poll(() => first.container.querySelector('img')?.src).toMatch(/^blob:/);
	const { src } = first.container.querySelector('img')!;
	const second = await render(MealPlate, { image });
	await expect.poll(() => second.container.querySelector('img')?.src).toBe(src);

	vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
	await first.unmount();
	vi.advanceTimersByTime(60_000);
	expect(revoke).not.toHaveBeenCalledWith(src);
	await second.unmount();
	vi.advanceTimersByTime(60_000);
	expect(revoke).toHaveBeenCalledExactlyOnceWith(src);
	await shared.pictures.delete(id);
});

test('a recipe made while planning a meal can have an uploaded photo', async () => {
	await render(ScheduleDashboard, {
		meals: [],
		initialUiState: {
			scheduleMode: 'multi-day',
			scheduleAnchorDate: dateKey(new Date()),
			dailyScroll: null
		},
		onupload: vi.fn<(file: File) => Promise<string>>()
	});
	await page.getByRole('button', { name: 'Add meal' }).first().click();
	await page.getByPlaceholder('Recipe name or https://…').fill('Leek pie');
	await page.getByRole('option', { name: 'New recipe: Leek pie' }).click();
	await page.getByRole('button', { name: 'Change picture' }).click();
	await expect.element(page.getByRole('button', { name: 'Upload photo' })).toBeEnabled();
});

test('a photo that changed on its website shows its new version a day later', async () => {
	const url = 'https://example.test/soup.png';
	let version = 'old';
	const fetcher = vi
		.spyOn(globalThis, 'fetch')
		.mockImplementation(
			async () => new Response(version, { headers: { 'content-type': 'image/png' } })
		);
	const show = async (): Promise<string> => {
		const work: Promise<unknown>[] = [];
		const response = await answerPhoto(new Request(url), (task) => work.push(task));
		await Promise.all(work);
		return response.text();
	};
	expect(await show()).toBe('old');
	version = 'new';
	expect(await show()).toBe('old');

	const tomorrow = Date.now() + 25 * 60 * 60 * 1_000;
	vi.spyOn(Date, 'now').mockReturnValue(tomorrow);
	// The stored copy shows at once, and the next time shows what the website has now.
	expect(await show()).toBe('old');
	// The browser's own copy can be as old, so it has to ask the website.
	expect(fetcher).toHaveBeenLastCalledWith(url, expect.objectContaining({ cache: 'no-cache' }));
	expect(await show()).toBe('new');
});
