import type { MaalDatabase } from '$lib/client/local/database.js';
import type { RecipeAggregate } from '$lib/domain/recipes/schema.js';
import type { PictureChoice } from '$lib/menu/menu-types.js';

import { replaceRecipePicture, type RecipeCommandContext } from './commands.js';

/** The photo each saved recipe still waits for. A later choice for the recipe takes it out. */
const awaited = new Map<string, Promise<string>>();

/**
 * Saves a recipe without waiting for a photo that is still being prepared. The photo follows as a
 * change of the picture alone, unless the picture was chosen again or changed since. `onfailed` hears
 * about a photo that can't be used, because the editor is closed by then.
 */
export const saveWithPicture = async <Saved extends { readonly recipe: RecipeAggregate }>(
	database: MaalDatabase,
	context: Omit<RecipeCommandContext, 'occurredAt'>,
	input: {
		readonly recipeId: string;
		readonly picture: PictureChoice;
		readonly save: () => Promise<Saved>;
		readonly onfailed: (error: unknown) => void;
	}
): Promise<Saved> => {
	const { picture, onfailed } = input;
	// Before the save, so a photo that is ready meanwhile can't land after it.
	if (picture !== 'unchanged') awaited.delete(input.recipeId);
	const saved = await input.save();
	if (typeof picture === 'string') return saved;

	const { id, imageUrl } = saved.recipe;
	const isAwaited = () => awaited.get(id) === picture;
	awaited.set(id, picture);
	void picture
		.then((address) =>
			replaceRecipePicture(database, context, id, address, {
				if: (current) => isAwaited() && current.imageUrl === imageUrl
			})
		)
		.catch((error: unknown) => {
			if (isAwaited()) onfailed(error);
		})
		.finally(() => {
			if (isAwaited()) awaited.delete(id);
		});
	return saved;
};
