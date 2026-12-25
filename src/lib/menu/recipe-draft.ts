import { emptyRecipeMenuStats } from '$lib/menu/recipe-defaults';
import type { RecipeMenuItem } from '$lib/menu/menu-types';
import * as m from '$lib/paraglide/messages';

export const createDraftRecipe = (
	createId: () => string,
	title: string = m.menu_new_recipe()
): RecipeMenuItem => ({
	id: `draft-recipe-${createId()}`,
	title,
	description: '',
	ingredientCount: 0,
	...emptyRecipeMenuStats(),
	ingredients: [{ amount: '', item: '' }],
	instructions: [{ position: 1, text: '' }]
});
