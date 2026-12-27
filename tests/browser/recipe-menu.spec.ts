import { expect, test, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import { uuidv7 } from 'uuidv7';

import { openMaalDatabase } from '$lib/client/local/database.js';
import { createRecipeFromEditor } from '$lib/client/recipes/commands.js';
import { confirmUrlImport } from '$lib/client/recipes/url-import.js';
import MyMenuDashboard from '$lib/components/menu/my-menu-dashboard.svelte';
import { myMenuRecipes } from '$lib/components/menu/my-menu-fixtures.js';
import type { RecipeImportedCandidate } from '$lib/domain/recipes/schema.js';
import type { RecipeMenuItem } from '$lib/menu/menu-types.js';
import {
	importedCandidateToMenuItem,
	recipeAggregateToMenuItem,
	recipeMenuItemToEditorPatch
} from '$lib/menu/recipe-local-adapter.js';
import '../../src/routes/layout.css';

test('preserves the approved recipe library and editor interactions', async () => {
	const onsave = vi.fn<(recipe: RecipeMenuItem) => void>();
	const screen = await render(MyMenuDashboard, { recipes: myMenuRecipes.slice(0, 2), onsave });

	await expect
		.element(screen.getByRole('button', { name: 'Open Chicken rice bowls' }))
		.toBeVisible();
	await screen.getByRole('button', { name: 'Add recipe' }).click();
	await expect.element(page.getByRole('heading', { name: 'Add recipe' })).toBeVisible();
	await page.getByLabelText('Title').fill('Freezer tomato soup');
	await page.getByRole('button', { name: 'Ingredient 1', exact: true }).click();
	await page.getByPlaceholder('Search foods').fill('tomatoes');
	await userEvent.keyboard('{Escape}');
	await page.getByRole('button', { name: 'Save recipe' }).click();

	await expect.poll(() => onsave.mock.calls.length).toBe(1);
	expect(onsave.mock.calls[0]?.[0]).toMatchObject({
		title: 'Freezer tomato soup',
		ingredients: [{ amount: '', item: 'tomatoes' }]
	});
});

test('loads the next window of recipe cards as the list scrolls', async () => {
	// Many screens more than one scroll can fill, on any screen. Not a multiple of the step.
	const recipes = Array.from({ length: 500 }, (_, index) => ({
		...myMenuRecipes[0]!,
		id: `scroll-recipe-${index}`,
		title: `Scroll recipe ${index}`
	}));
	const screen = await render(MyMenuDashboard, { recipes });
	// One phone screen, as in the app. Without a height nothing scrolls, and every recipe is in view.
	screen.container.style.cssText = 'width: 390px; height: 700px';
	const cards = screen.getByRole('button', { name: /^Open Scroll recipe/ });

	const count = () => cards.elements().length;
	/** The number of cards once it stays the same. How many steps fill a screen depends on its fonts. */
	const settled = async () => {
		let before = -1;
		while (before !== count()) {
			before = count();
			await new Promise((resolve) => setTimeout(resolve, 300));
		}
		return before;
	};

	const first = await settled();
	expect(first).toBeLessThan(recipes.length);
	expect(first % 24).toBe(0);
	expect(screen.getByRole('button', { name: /show more/i }).elements()).toHaveLength(0);

	cards.elements().at(-1)!.scrollIntoView();
	await expect.poll(count).toBeGreaterThan(first);
	const next = await settled();
	expect(next).toBeLessThan(recipes.length);
	expect(next % 24).toBe(0);
});

test.each(['draft', 'existing'])(
	'preserves parsed URL import data when saving a %s recipe',
	async (kind) => {
		const database = await openMaalDatabase(`sheet-import-${crypto.randomUUID()}`);
		try {
			const context = {
				authSlotId: 'slot-alice',
				ownerUserId: 'user_alice',
				originDeviceId: uuidv7()
			};
			const original = await createRecipeFromEditor(
				database,
				context,
				recipeMenuItemToEditorPatch(myMenuRecipes[0]!)
			);
			const imported: RecipeImportedCandidate = {
				...original,
				title: 'Imported tomato soup',
				sourceUrl: 'https://example.com/soup',
				sourceHtmlHash: 'sha256:imported',
				parseConfidence: 0.9,
				instructionEvents: [
					{
						id: uuidv7(),
						recipeInstructionId: original.instructions[0]!.id,
						kind: 'action',
						appliance: null,
						sourceText: 'Simmer',
						value: null,
						unitId: null,
						baseValue: null,
						baseUnitId: null,
						confidence: 0.9,
						createdAt: original.createdAt
					}
				],
				classifications: [
					{
						id: uuidv7(),
						kind: 'diet',
						value: 'Vegetarian',
						normalizedValue: 'vegetarian',
						schemaOrgValue: null,
						locale: 'en',
						confidence: 1,
						createdAt: original.createdAt
					}
				],
				nutritionFacts: [
					{
						id: uuidv7(),
						nutrient: 'calories',
						schemaOrgProperty: 'calories',
						originalText: '200 kcal',
						amount: 200,
						unitId: null,
						baseAmount: null,
						baseUnitId: null,
						locale: 'en',
						confidence: 1,
						createdAt: original.createdAt,
						updatedAt: original.updatedAt
					}
				]
			};
			const onimporturl = vi.fn(async () =>
				importedCandidateToMenuItem(imported, 'draft-recipe-import')
			);
			const onsave = vi.fn(async (recipe: RecipeMenuItem) => {
				if (recipe.importedCandidate) {
					await confirmUrlImport(database, context, recipe.importedCandidate, recipe);
				}
			});
			const screen = await render(MyMenuDashboard, {
				recipes: [recipeAggregateToMenuItem(original)],
				onimporturl,
				onsave
			});
			await screen
				.getByRole('button', {
					name: kind === 'draft' ? 'Add recipe' : `Open ${original.title}`
				})
				.click();
			await page.getByRole('textbox', { name: 'Link' }).fill('https://example.com/soup');
			await page.getByRole('button', { name: 'Import', exact: true }).click();
			await expect
				.element(page.getByLabelText('Title', { exact: true }))
				.toHaveValue(imported.title);
			await page.getByLabelText('Title', { exact: true }).fill('Edited imported soup');
			await page.getByRole('button', { name: 'Save recipe' }).click();
			await expect.poll(() => onsave.mock.calls.length).toBe(1);
			expect(onimporturl).toHaveBeenCalledWith(imported.sourceUrl);
			expect(onsave.mock.calls[0]?.[0].importedCandidate).toEqual(imported);
			if (kind === 'existing') expect(onsave.mock.calls[0]?.[0].id).toBe(original.id);
			await expect
				.poll(async () =>
					(await database.recipes.toArray()).find(
						(recipe) => 'title' in recipe && recipe.title === 'Edited imported soup'
					)
				)
				.toMatchObject({
					sourceHtmlHash: imported.sourceHtmlHash,
					instructionEvents: imported.instructionEvents,
					classifications: imported.classifications,
					nutritionFacts: imported.nutritionFacts
				});
			expect(await database.recipes.count()).toBe(kind === 'draft' ? 2 : 1);

			await screen.getByRole('button', { name: 'Add recipe' }).click();
			await page.getByLabelText('Title', { exact: true }).fill('Manual recipe');
			await page.getByRole('button', { name: 'Save recipe' }).click();
			await expect.poll(() => onsave.mock.calls.length).toBe(2);
			expect(onsave.mock.calls[1]?.[0].importedCandidate).toBeUndefined();
		} finally {
			await database.delete();
		}
	}
);

test('a hidden checkbox lets a tap on the edge of the plate through to the recipe', async () => {
	const screen = await render(MyMenuDashboard, { recipes: [myMenuRecipes[0]!] });
	const checkbox = screen.getByRole('checkbox', { name: /^Select/ });
	await expect.element(checkbox).toBeInTheDocument();
	checkbox.element().scrollIntoView({ block: 'center' });
	const box = checkbox.element().getBoundingClientRect();
	const underFinger = () =>
		document
			.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)
			?.closest('button')
			?.getAttribute('aria-label');

	// A dialog of an earlier test may still hold on to the taps for a moment.
	await expect.poll(underFinger).toBe(`Open ${myMenuRecipes[0]!.title}`);
	await screen.getByRole('button', { name: 'Select', exact: true }).click();
	await expect.poll(underFinger).toBe(`Select ${myMenuRecipes[0]!.title}`);
});

test('selecting in the archive ends the selection in the menu, and the other way around', async () => {
	const screen = await render(MyMenuDashboard, {
		recipes: [{ ...myMenuRecipes[0]!, title: 'Tomato soup' }],
		archivedRecipes: [
			{ ...myMenuRecipes[1]!, title: 'Old stew', archivedAt: '2026-08-20T10:00:00.000Z' }
		]
	});
	const inMenu = screen.getByRole('checkbox', { name: 'Select Tomato soup' });
	const inArchive = screen.getByRole('checkbox', { name: 'Select Old stew' });
	const bar = screen.getByRole('group', { name: '1 selected' });
	await screen.getByRole('button', { name: 'Archive (1)' }).click();

	await inMenu.click();
	await expect.element(bar.getByRole('button', { name: 'Archive', exact: true })).toBeVisible();

	await inArchive.click();
	await expect.element(inMenu).not.toBeChecked();
	expect(bar.elements()).toHaveLength(1);
	await expect.element(bar.getByRole('button', { name: 'Delete forever' })).toBeVisible();

	await inMenu.click();
	await expect.element(inArchive).not.toBeChecked();
	expect(bar.elements()).toHaveLength(1);
	await expect.element(bar.getByRole('button', { name: 'Archive', exact: true })).toBeVisible();
});

test('keeps recovery controls and states that copied meals survive permanent deletion', async () => {
	const onrestore = vi.fn<(recipe: RecipeMenuItem) => void>();
	const onpermanentdelete = vi.fn<(recipes: RecipeMenuItem[]) => void>();
	const deleted = { ...myMenuRecipes[0]!, archivedAt: '2026-08-20T10:00:00.000Z' };
	const screen = await render(MyMenuDashboard, {
		archivedRecipes: [deleted],
		onrestore,
		onpermanentdelete
	});

	await screen.getByRole('button', { name: 'Archive (1)' }).click();
	await expect.element(page.getByText(/^Archived August 20/)).toBeVisible();
	await page.getByRole('button', { name: 'Delete forever' }).click();
	await expect
		.element(page.getByText(/Meals already copied from Chicken rice bowls stay in the household/))
		.toBeVisible();
	await page.getByRole('button', { name: 'Delete 1 recipe forever' }).click();
	await expect.poll(() => onpermanentdelete.mock.calls.length).toBe(1);
	expect(onrestore).not.toHaveBeenCalled();
});

/**
 * A menu whose recipes move to the archive and back. `write` is the database: it says when the menu
 * hears about an archived recipe, which is usually a moment after the write.
 */
const renderMenu = async (
	titles: string[],
	write: (tellMenu: () => Promise<void>) => Promise<void> = async (tellMenu) => {
		setTimeout(() => void tellMenu(), 50);
	}
) => {
	let recipes = titles.map((title, index) => ({ ...myMenuRecipes[index]!, title }));
	let archivedRecipes: RecipeMenuItem[] = [];
	const update = (): Promise<void> => screen.rerender({ recipes, archivedRecipes });
	const screen = await render(MyMenuDashboard, {
		recipes,
		archivedRecipes,
		ondelete: (gone: RecipeMenuItem) => {
			recipes = recipes.filter(({ id }) => id !== gone.id);
			archivedRecipes = [...archivedRecipes, gone];
			return write(update);
		},
		onrestore: async (back: RecipeMenuItem) => {
			archivedRecipes = archivedRecipes.filter(({ id }) => id !== back.id);
			recipes = [...recipes, back];
			await update();
		}
	});
	return screen;
};

test('selected recipes are archived together, and one Undo brings them all back', async () => {
	const screen = await renderMenu(['Tomato soup', 'Old stew', 'Pasta']);
	const soup = screen.getByRole('button', { name: 'Open Tomato soup' });
	await screen.getByRole('checkbox', { name: 'Select Tomato soup' }).click();
	await screen.getByRole('checkbox', { name: 'Select Old stew' }).click();
	await screen.getByRole('button', { name: 'Archive', exact: true }).click();

	const undo = screen.getByRole('group', { name: '2 recipes archived' });
	await expect.element(undo).toBeVisible();
	await expect.element(undo.getByRole('button', { name: 'Undo' })).toHaveFocus();
	expect(soup.elements()).toHaveLength(0);

	await undo.getByRole('button', { name: 'Undo' }).click();
	await expect.element(soup).toBeVisible();
	await expect.element(screen.getByRole('button', { name: 'Open Old stew' })).toBeVisible();
	await expect.poll(() => undo.elements().length).toBe(0);
});

test('archiving an open recipe only asks when it would lose unsaved changes', async () => {
	const screen = await renderMenu(['Tomato soup', 'Old stew']);
	await screen.getByRole('button', { name: 'Open Tomato soup' }).click();
	await page.getByRole('button', { name: 'Archive', exact: true }).click();
	await expect.element(screen.getByRole('group', { name: 'Recipe archived' })).toBeVisible();

	await screen.getByRole('button', { name: 'Open Old stew' }).click();
	await page.getByLabelText('Title', { exact: true }).fill('Better stew');
	await page.getByRole('button', { name: 'Archive', exact: true }).click();
	await expect.element(page.getByRole('heading', { name: 'Archive this recipe?' })).toBeVisible();
	await page.getByRole('button', { name: 'Keep recipe' }).click();
	await expect.element(page.getByLabelText('Title', { exact: true })).toHaveValue('Better stew');
});

test('a recipe that could not be archived shows again, with the reason', async () => {
	const screen = await renderMenu(['Tomato soup'], () => Promise.reject(new Error('full')));
	await screen.getByRole('button', { name: 'Open Tomato soup' }).click();
	await page.getByRole('button', { name: 'Archive', exact: true }).click();

	await expect.element(screen.getByRole('alert')).toBeVisible();
	const card = screen.getByRole('button', { name: 'Open Tomato soup' }).element();
	expect(getComputedStyle(card.closest('.recipe')!).opacity).toBe('1');
});

test('removing an ingredient puts the focus on the next one, not on the close button', async () => {
	const recipe = {
		...myMenuRecipes[0]!,
		ingredients: ['rice', 'chicken', 'lime'].map((item) => ({ amount: '1', item }))
	};
	const screen = await render(MyMenuDashboard, { recipes: [recipe] });
	await screen.getByRole('button', { name: `Open ${recipe.title}` }).click();
	await page.getByRole('button', { name: 'Remove ingredient 1' }).click();
	await expect.element(page.getByRole('button', { name: 'Ingredient 1: chicken' })).toBeVisible();
	await expect.element(page.getByRole('button', { name: 'Remove ingredient 1' })).toHaveFocus();
});

test('a recipe saved right after removing an ingredient is saved without it', async () => {
	const onsave = vi.fn<(recipe: RecipeMenuItem) => void>();
	const recipe = {
		...myMenuRecipes[0]!,
		ingredients: ['rice', 'chicken'].map((item) => ({ amount: '1', item }))
	};
	const screen = await render(MyMenuDashboard, { recipes: [recipe], onsave });
	await screen.getByRole('button', { name: `Open ${recipe.title}` }).click();
	const remove = page.getByRole('button', { name: 'Remove ingredient 1' });
	const save = page.getByRole('button', { name: 'Save recipe' });
	await expect.element(remove).toBeVisible();
	(remove.element() as HTMLElement).click();
	(save.element() as HTMLElement).click();
	await expect.poll(() => onsave.mock.calls.length).toBe(1);
	expect(onsave.mock.calls[0]?.[0].ingredients).toMatchObject([{ item: 'chicken' }]);
});

test('the bookmark shortcut leaves an open recipe alone', async () => {
	const screen = await renderMenu(['Tomato soup']);
	await screen.getByRole('button', { name: 'Open Tomato soup' }).click();
	const save = page.getByRole('button', { name: 'Save recipe' });
	await expect.element(save).toBeVisible();
	(save.element() as HTMLElement).focus();
	await userEvent.keyboard('{Control>}d{/Control}');
	await expect.element(save).toBeVisible();
	// Without Control it does archive, so the key did reach the editor.
	await userEvent.keyboard('d');
	await expect.element(screen.getByRole('group', { name: 'Recipe archived' })).toBeVisible();
});

test('archiving another recipe gives its Undo the full time again', async () => {
	const screen = await renderMenu(['Tomato soup', 'Old stew'], (tellMenu) => tellMenu());
	const undo = screen.getByRole('group', { name: 'Recipe archived' });
	const archive = async (title: string) => {
		await screen.getByRole('button', { name: `Open ${title}` }).click();
		await page.getByRole('button', { name: 'Archive', exact: true }).click();
		await expect
			.poll(() => screen.getByRole('button', { name: `Open ${title}` }).elements().length)
			.toBe(0);
		await expect.element(undo).toBeVisible();
	};
	vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
	try {
		await archive('Tomato soup');
		vi.advanceTimersByTime(6000);
		await archive('Old stew');
		vi.advanceTimersByTime(6000);
		await expect.element(undo).toBeVisible();
		vi.advanceTimersByTime(3000);
		await expect.poll(() => undo.elements().length).toBe(0);
	} finally {
		vi.useRealTimers();
	}
});
