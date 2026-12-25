import Dexie from 'dexie';
import { afterEach, beforeEach, expect, test } from 'vitest';

import { openMaalDatabase, type MaalDatabase } from '$lib/client/local/database.js';
import { savePicture } from '$lib/client/pictures/store.js';
import { uploadedPictureId } from '$lib/domain/pictures.js';

let database: MaalDatabase;

beforeEach(async () => {
	database = await openMaalDatabase(`pictures-${crypto.randomUUID()}`);
});

afterEach(async () => {
	database.close();
	await Dexie.delete(database.name);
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
