import type { UtcInstant } from '$lib/domain/contracts/primitives.js';
import { uploadedPictureId } from '$lib/domain/pictures.js';
import type { RecipeMenuItem } from '$lib/menu/menu-types.js';

import type { MaalDatabase } from './database.js';

/** A recipe as it stood in the editor, with what someone had typed. */
export interface UnfinishedRecipe {
	readonly recipe: RecipeMenuItem;
	/** `chosen` when `recipe.image` is a picture they picked, which a save has to store. */
	readonly picture: 'unchanged' | 'chosen';
}

/** What someone typed in the search for a meal to add, and the day they add it to. */
export interface UnfinishedMeal {
	readonly date?: string;
	readonly query: string;
}

interface Unfinished {
	recipe: UnfinishedRecipe;
	meal: UnfinishedMeal;
}

/** Whose it is. Another profile or household on this device never sees it. */
interface Owner {
	readonly profileId: string;
	readonly householdId: string;
}

const PREFIX = 'unfinished:';
const keyOf = ({ profileId, householdId }: Owner, what: keyof Unfinished): string =>
	`${PREFIX}${profileId}:${householdId}:${what}`;

/**
 * Remembers on this device what someone was doing when they left to look at the plans, also while
 * they pay on Stripe's site. It never syncs. The screen that shows it again also forgets it.
 */
export const keepUnfinished = async <What extends keyof Unfinished>(
	database: MaalDatabase,
	owner: Owner,
	what: What,
	value: Unfinished[What]
): Promise<void> => {
	await database.uiState.put({ key: keyOf(owner, what), value });
};

export const readUnfinished = async <What extends keyof Unfinished>(
	database: MaalDatabase,
	owner: Owner,
	what: What
): Promise<Unfinished[What] | null> =>
	((await database.uiState.get(keyOf(owner, what)))?.value as Unfinished[What] | undefined) ?? null;

/**
 * Call it once it is back on screen. A photo that only the open recipe has by then counts as just
 * added, so the cleanup of unused pictures leaves it as long as any new one.
 */
export const forgetUnfinished = (
	database: MaalDatabase,
	owner: Owner,
	what: keyof Unfinished
): Promise<void> =>
	database.transaction('rw', database.uiState, database.pictures, async () => {
		if (what === 'recipe') {
			const unfinished = await readUnfinished(database, owner, what);
			const photo = uploadedPictureId(unfinished?.recipe.image);
			const createdAt = new Date().toISOString() as UtcInstant;
			if (photo) await database.pictures.update(photo, { createdAt });
		}
		await database.uiState.delete(keyOf(owner, what));
	});

/** Call it when the profile or household with this ID leaves the device. */
export const forgetUnfinishedOf = async (database: MaalDatabase, id: string): Promise<void> => {
	await database.uiState
		.where('key')
		.startsWith(PREFIX)
		.filter(({ key }) => key.split(':').includes(id))
		.delete();
};

/** The pictures of recipes nobody saved yet. */
export const unfinishedImages = async (database: MaalDatabase): Promise<string[]> => {
	const kept = await database.uiState.where('key').startsWith(PREFIX).toArray();
	return kept.flatMap(({ value }) => {
		const image = (value as Partial<UnfinishedRecipe>).recipe?.image;
		return image ? [image] : [];
	});
};
