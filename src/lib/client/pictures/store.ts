import { asLocalCommitError } from '$lib/client/local/commands.js';
import { runTrackedLocalCommit } from '$lib/client/local/commit-activity.js';
import type { MaalDatabase } from '$lib/client/local/database.js';
import { unfinishedImages } from '$lib/client/local/unfinished.js';
import type { UtcInstant } from '$lib/domain/contracts/primitives.js';
import {
	PICTURE_SCHEME,
	newPictureId,
	pictureAddress,
	uploadedPictureId
} from '$lib/domain/pictures.js';
import * as m from '$lib/paraglide/messages';
import { errorText, isDeviceFull } from '$lib/readable-error.js';

import { shrinkPicture } from './shrink.js';

/** How long a picture may wait for the recipe it was chosen for to be saved. */
const UNSAVED_PICTURE_MS = 24 * 60 * 60 * 1_000;

/**
 * Stores a photo on this device and returns the address a recipe keeps for it. `uploadUserId` is the
 * person whose subscription, now or later, sends it to the server.
 */
export const savePicture = async (
	database: MaalDatabase,
	file: Blob,
	uploadUserId: string
): Promise<string> => {
	const blob = await shrinkPicture(file);
	const id = await newPictureId(uploadUserId, await blob.arrayBuffer());
	try {
		await runTrackedLocalCommit(database.name, 'save picture', () =>
			// The same photo added twice in one millisecond has one ID, and is one picture.
			database.pictures.put({
				id,
				blob,
				createdAt: new Date().toISOString() as UtcInstant,
				uploadUserId
			})
		);
	} catch (error) {
		throw asLocalCommitError(error, 'save picture');
	}
	return pictureAddress(id);
};

/** Where `meta` keeps the photo a saved recipe still waits for (`save-with-picture.ts`). */
export const WAITING_PHOTO_PREFIX = 'recipeWaitingForPhoto:';
export const waitingPhotoKey = (recipeId: string): string => `${WAITING_PHOTO_PREFIX}${recipeId}`;

/** What to tell someone when a photo failed after its recipe was saved, and the editor is closed. */
export const lostPhotoMessage = (title: string, error: unknown): string =>
	isDeviceFull(error)
		? m.menu_saved_without_photo_device_full({ title })
		: `${m.menu_saved_without_photo({ title })} ${errorText(error, '')}`.trimEnd();

/** The uploaded pictures that recipes, their versions, and meals on this device show. */
export const picturesInUse = async (database: MaalDatabase): Promise<Set<string>> => {
	const addresses = await Promise.all([
		database.recipes.where('imageUrl').startsWith(PICTURE_SCHEME).uniqueKeys(),
		database.recipeVersions.where('recipe.imageUrl').startsWith(PICTURE_SCHEME).uniqueKeys(),
		database.meals.where('imageUrl').startsWith(PICTURE_SCHEME).uniqueKeys()
	]);
	return new Set(addresses.flat().flatMap((address) => uploadedPictureId(address) ?? []));
};

const snapshotPicture = (snapshot: unknown): string | undefined => {
	if (typeof snapshot !== 'object' || snapshot === null) return;
	const { imageUrl, recipe } = snapshot as { imageUrl?: unknown; recipe?: unknown };
	return uploadedPictureId(imageUrl) ?? snapshotPicture(recipe);
};

/**
 * Deletes the pictures nothing on this device uses. One added after `before` stays, because its
 * recipe may still be open in the editor.
 */
export const removeUnusedPictures = async (
	database: MaalDatabase,
	before = new Date(Date.now() - UNSAVED_PICTURE_MS).toISOString()
): Promise<void> => {
	const { pictures, recipes, recipeVersions, meals, outbox, uiState } = database;
	const tables = [pictures, recipes, recipeVersions, meals, outbox, uiState];
	await database.transaction('rw', tables, async () => {
		const used = await picturesInUse(database);
		for (const image of await unfinishedImages(database)) {
			const id = uploadedPictureId(image);
			if (id) used.add(id);
		}
		const unused = new Set(
			(
				await pictures.filter(({ id, createdAt }) => !used.has(id) && createdAt < before).toArray()
			).map(({ id }) => id)
		);
		if (unused.size === 0) return;
		// An edit that waits to upload can hold a record that is not in its store right now.
		await outbox.each(({ snapshot, authoritativeSnapshot }) => {
			for (const id of [snapshot, authoritativeSnapshot].map(snapshotPicture)) {
				if (id) unused.delete(id);
			}
		});
		await pictures.bulkDelete([...unused]);
	});
};
