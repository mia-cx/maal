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
