import { expect, test, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';

import AddMealDialog from '$lib/components/dashboard/add-meal-dialog.svelte';
import { myMenuRecipes } from '$lib/components/menu/my-menu-fixtures.js';
import type { RecipeMenuItem } from '$lib/menu/menu-types.js';
import '../../src/routes/layout.css';

test('a recipe is listed with the household’s own time', async () => {
	const recipes = [
		{ ...myMenuRecipes[0]!, title: 'Soup', cookTimeMinutes: 20, ownCookTimeMinutes: 35 }
	];
	render(AddMealDialog, { open: true, recipes, onexisting: vi.fn() });
	await expect.element(page.getByRole('option', { name: 'Soup' })).toHaveTextContent('35 min');
});

test('a search from before the recipes are read finds them, and never says there are none', async () => {
	const props = { open: true, onexisting: vi.fn(), onnewrecipe: vi.fn() };
	const { rerender } = await render(AddMealDialog, { ...props, recipes: null });
	await page.getByRole('combobox').fill('Soup');
	await userEvent.keyboard('{Enter}');
	expect(props.onnewrecipe).not.toHaveBeenCalled();
	await expect.element(page.getByText('No matching recipes')).not.toBeInTheDocument();

	await rerender({ recipes: [{ ...myMenuRecipes[0]!, title: 'Soup' }] });
	await expect.element(page.getByRole('option', { selected: true })).toHaveTextContent('Soup');
	await userEvent.keyboard('{Enter}');
	expect(props.onexisting).toHaveBeenCalledOnce();
});

test('the arrow keys keep the active recipe in sight, and the field points to it', async () => {
	await page.viewport(390, 844);
	const onexisting = vi.fn<(recipe: RecipeMenuItem) => void>();
	const recipes = Array.from({ length: 12 }, (_, index) => ({
		...myMenuRecipes[0]!,
		id: `recipe-${index}`,
		title: `Recipe ${String(index).padStart(2, '0')}`
	}));
	render(AddMealDialog, { open: true, recipes, onexisting });
	const field = page.getByRole('combobox');
	await field.click();

	await userEvent.keyboard('{ArrowDown>9/}');

	const active = page.getByRole('option', { selected: true });
	await expect.element(active).toBeInViewport();
	const list = page.getByRole('listbox').element().getBoundingClientRect();
	const option = active.element().getBoundingClientRect();
	expect(option.bottom).toBeLessThanOrEqual(list.bottom + 1);
	await expect.element(field).toHaveAttribute('aria-activedescendant', active.element().id);

	const title = active.element().textContent ?? '';
	await userEvent.keyboard('{Enter}');
	expect(title).toContain(onexisting.mock.calls[0]?.[0].title);
});
