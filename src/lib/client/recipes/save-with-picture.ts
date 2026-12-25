/**
 * Saves a recipe without waiting for a photo that is still being prepared. The photo follows as a
 * change of the picture alone. Until then the device keeps the chosen file, so a closed tab loses
 * nothing and the next start goes on with it.
 */
import { Schema } from 'effect';
import { uuidv7 } from 'uuidv7';

import { asLocalCommitError } from '$lib/client/local/commands.js';
import type { MaalDatabase } from '$lib/client/local/database.js';
import { signedOutAuthSlotId } from '$lib/client/local/profiles.js';
import type { MetaRecord } from '$lib/client/local/records.js';
import { PictureError } from '$lib/client/pictures/shrink.js';
import { WAITING_PHOTO_PREFIX, savePicture, waitingPhotoKey } from '$lib/client/pictures/store.js';
import { DomainIdSchema } from '$lib/domain/contracts/primitives.js';
import type { RecipeAggregate } from '$lib/domain/recipes/schema.js';
import type { PictureChoice } from '$lib/menu/menu-types.js';

import { replaceRecipePicture, type RecipeCommandContext } from './commands.js';

/** The photo a saved recipe still waits for. A later choice for the recipe removes it. */
interface WaitingPhoto {
	/** Tells it from a photo chosen later for the same recipe. */
	readonly id: string;
	readonly file: Blob;
	/** The picture the recipe was saved with. The photo only takes the place of this one. */
	readonly replaces: string | null;
}

const readWaitingPhoto = async (
	database: MaalDatabase,
	recipeId: string
): Promise<WaitingPhoto | undefined> =>
	(await database.meta.get(waitingPhotoKey(recipeId)))?.value as WaitingPhoto | undefined;

const ownerContext = async (
	database: MaalDatabase,
	ownerUserId: string
): Promise<RecipeCommandContext | null> => {
	const profile = await database.profiles.where('workosUserId').equals(ownerUserId).first();
	if (!profile) return null;
	const slot = await database.authSlots.where('profileId').equals(profile.profileId).first();
	const device = await database.meta.get('deviceId');
	return {
		authSlotId: slot?.authSlotId ?? signedOutAuthSlotId(profile.profileId),
		ownerUserId,
		originDeviceId: Schema.decodeUnknownSync(DomainIdSchema)(device?.value)
	};
};

/** Gives the recipe its photo, unless another picture was chosen or stored since. */
const attachPhoto = async (
	database: MaalDatabase,
	recipeId: string,
	ownerUserId: string,
	photoId: string,
	address: string
): Promise<void> => {
	const context = await ownerContext(database, ownerUserId);
	const { recipes, recipeVersions, outbox, meta } = database;
	await database.transaction('rw', recipes, recipeVersions, outbox, meta, async () => {
		const photo = await readWaitingPhoto(database, recipeId);
		if (photo?.id !== photoId) return;
		await meta.delete(waitingPhotoKey(recipeId));
		const recipe = await recipes.get(recipeId);
		if (!context || recipe?.imageUrl !== photo.replaces) return;
		await replaceRecipePicture(database, context, recipeId, address);
	});
};

/** A photo that gets ready during a save of its recipe waits until the save decided about it. */
const inTurn = <Result>(recipeId: string, run: () => Promise<Result>): Promise<Result> =>
	navigator.locks ? navigator.locks.request(waitingPhotoKey(recipeId), run) : run();

/** Waits for the prepared photo. A file that is no photo is forgotten; any other failure is retried. */
const finishPhoto = async (
	database: MaalDatabase,
	recipe: { readonly id: string; readonly ownerUserId: string },
	photoId: string,
	prepared: Promise<string>
): Promise<void> => {
	await Promise.allSettled([prepared]);
	await inTurn(recipe.id, async () => {
		try {
			await attachPhoto(database, recipe.id, recipe.ownerUserId, photoId, await prepared);
		} catch (error) {
			const isCurrent = (await readWaitingPhoto(database, recipe.id))?.id === photoId;
			if (!isCurrent) return;
			if (error instanceof PictureError) await database.meta.delete(waitingPhotoKey(recipe.id));
			throw error;
		}
	});
};

/** `onfailed` hears about a photo that can't be used, because the editor is closed by then. */
export const saveWithPicture = async <Saved extends { readonly recipe: RecipeAggregate }>(
	database: MaalDatabase,
	input: {
		readonly recipeId: string;
		readonly picture: PictureChoice;
		readonly save: () => Promise<Saved>;
		readonly onfailed: (error: unknown) => void;
	}
): Promise<Saved> => {
	const { picture, onfailed } = input;
	const saved = await inTurn(input.recipeId, async () => {
		const result = await input.save();
		// Only now, because a save that fails leaves the photo chosen before it.
		if (picture !== 'unchanged') await database.meta.delete(waitingPhotoKey(input.recipeId));
		return result;
	});
	if (typeof picture === 'string') return saved;

	const { recipe } = saved;
	const photo: WaitingPhoto = { id: uuidv7(), file: picture.file, replaces: recipe.imageUrl };
	try {
		await database.meta.put({
			key: waitingPhotoKey(recipe.id),
			value: photo,
			updatedAt: new Date().toISOString() as MetaRecord['updatedAt']
		});
	} catch (error) {
		// The recipe is saved, so a device without space for the photo does not fail the save.
		onfailed(asLocalCommitError(error, 'keep recipe photo'));
		return saved;
	}
	void finishPhoto(database, recipe, photo.id, picture.address).catch(onfailed);
	return saved;
};

/** Goes on with the photos that were still being prepared when Maal was last closed. */
export const attachWaitingPhotos = async (database: MaalDatabase): Promise<void> => {
	const notes = await database.meta.where('key').startsWith(WAITING_PHOTO_PREFIX).toArray();
	for (const { key, value } of notes) {
		const photo = value as WaitingPhoto;
		const recipe = await database.recipes.get(key.slice(WAITING_PHOTO_PREFIX.length));
		if (typeof recipe?.ownerUserId !== 'string') {
			await database.meta.delete(key);
			continue;
		}
		const { id, ownerUserId } = recipe;
		await finishPhoto(
			database,
			{ id, ownerUserId },
			photo.id,
			savePicture(database, photo.file, ownerUserId)
		).catch((error: unknown) => {
			if (database.isOpen()) console.warn('A photo did not reach its recipe.', error);
		});
	}
};
