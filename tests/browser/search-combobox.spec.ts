import { expect, test } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';

import SearchCombobox from '$lib/components/ui/search-combobox.svelte';
import '../../src/routes/layout.css';

/** Types on one element without a pause, the way a slow phone gets the letters of a fast typist. */
const typeAtOnce = (element: Element, text: string) => {
	for (const key of text) {
		element.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
	}
};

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
