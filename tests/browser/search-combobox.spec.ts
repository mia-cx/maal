import { expect, test } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';

import CatalogCombobox from '$lib/components/catalog-combobox.svelte';
import SearchCombobox from '$lib/components/ui/search-combobox.svelte';
import '../../src/routes/layout.css';

/** Types on one element without a pause, the way a slow phone gets the letters of a fast typist. */
const typeAtOnce = (element: Element, text: string) => {
	for (const key of text) {
		element.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
	}
};

test('a new unit that could not be saved on closing stays in the field', async () => {
	const screen = await render(CatalogCombobox, {
		kind: 'unit',
		value: '',
		label: 'Ingredient 1 unit',
		freeText: true,
		locale: 'en-US',
		canKeep: false,
		searchPlaceholder: 'Search units',
		options: [{ value: 'cup' }],
		sizeUnits: [{ value: 'ml' }],
		onadd: () => Promise.reject(new Error('The storage is full.'))
	});
	await screen.getByRole('button', { name: 'Ingredient 1 unit' }).click();
	await page.getByPlaceholder('Search units').fill('scoopful');
	await userEvent.keyboard('{Enter}');
	await expect.element(page.getByText('How much is 1 scoopful?')).toBeVisible();

	await userEvent.keyboard('{Escape}');

	await expect
		.element(screen.getByRole('button', { name: 'Ingredient 1 unit: scoopful' }))
		.toBeVisible();
});

test('keeps every letter typed before the search field has the focus', async () => {
	const screen = await render(SearchCombobox, {
		value: 'flour',
		label: 'Ingredient 1',
		freeText: true,
		searchPlaceholder: 'Search foods',
		options: [{ value: 'flour' }, { value: 'chili' }]
	});
	const field = screen.getByRole('button', { name: 'Ingredient 1' });

	typeAtOnce(field.element(), 'chili cr');

	const search = page.getByPlaceholder('Search foods');
	await expect.element(search).toHaveFocus();
	await expect.element(search).toHaveValue('chili cr');
	// Nothing is selected, so the next letter adds to the text.
	const { selectionStart, selectionEnd } = search.element() as HTMLInputElement;
	expect([selectionStart, selectionEnd]).toEqual([8, 8]);
});

test('every option of a long list can be reached by scrolling and with the arrow keys', async () => {
	let picked = '';
	const screen = await render(SearchCombobox, {
		value: '',
		label: 'Ingredient 1',
		freeText: true,
		searchPlaceholder: 'Search foods',
		options: Array.from({ length: 300 }, (_, index) => ({ value: `food ${index + 1}` })),
		onchange: (value) => (picked = value)
	});
	const field = screen.getByRole('button', { name: 'Ingredient 1' });
	await field.click();
	const list = page.getByRole('listbox');
	await expect.element(page.getByRole('option', { name: 'food 1', exact: true })).toBeVisible();
	const height = (list.element() as HTMLElement).offsetHeight;

	await userEvent.keyboard('{ArrowDown}{ArrowDown}');
	await expect
		.poll(() => {
			list.element().scrollTo({ top: list.element().scrollHeight });
			return page.getByRole('option', { name: 'food 300', exact: true }).elements().length;
		})
		.toBe(1);
	expect((list.element() as HTMLElement).offsetHeight).toBe(height);
	// More options never move the highlight.
	await expect
		.element(page.getByRole('option', { name: 'food 3', exact: true }))
		.toHaveAttribute('aria-selected', 'true');

	// Every food matches this, and drawing them all would make each letter slow.
	await userEvent.keyboard('food');
	await expect.poll(() => page.getByRole('option').elements().length).toBeLessThan(100);
	await userEvent.keyboard('{Backspace}{Backspace}{Backspace}{Backspace}{End}');
	await expect.poll(() => page.getByRole('option').elements().length).toBe(300);

	await userEvent.keyboard('{Escape}');
	await expect.element(list).not.toBeInTheDocument();
	await field.click();
	await expect.element(page.getByRole('option', { name: 'food 1', exact: true })).toBeVisible();
	// Drawing them all again would make every next opening slow.
	expect(page.getByRole('option').elements().length).toBeLessThan(100);
	const last = page.getByRole('option', { name: 'food 300', exact: true });
	await userEvent.keyboard('{ArrowUp}');
	await expect.element(last).toHaveAttribute('aria-selected', 'true');

	// Enter never picks an option that is out of sight.
	list.element().scrollTo({ top: 0 });
	await page.getByRole('option', { name: 'food 2', exact: true }).hover();
	await userEvent.keyboard('{End}');
	await expect.element(last).toBeInViewport();
	await userEvent.keyboard('{Enter}');
	expect(picked).toBe('food 300');
	await expect.element(field).toHaveFocus();
});

test('a list opens on the current option, however far down it is', async () => {
	const screen = await render(SearchCombobox, {
		value: '80',
		label: 'Unit',
		searchPlaceholder: 'Search units',
		options: Array.from({ length: 120 }, (_, index) => ({
			value: String(index),
			label: `unit ${index}`
		}))
	});

	await screen.getByRole('button', { name: 'Unit: unit 80' }).click();

	const current = page.getByRole('option', { name: 'unit 80', exact: true });
	await expect.element(current).toHaveAttribute('aria-selected', 'true');
	await expect.element(current).toBeInViewport();
});
