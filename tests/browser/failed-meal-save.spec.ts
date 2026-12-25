import { expect, test, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';

import ScheduleDashboard from '$lib/components/dashboard/schedule-dashboard.svelte';
import { dateKey } from '$lib/components/dashboard/schedule-date.js';
import type { Meal } from '$lib/components/dashboard/schedule-types.js';
import { myMenuRecipes } from '$lib/components/menu/my-menu-fixtures.js';
import { LocalQuotaExceededError } from '$lib/domain/contracts/errors.js';
import '../../src/routes/layout.css';

const storageFull = 'This device has no storage left, so nothing was saved.';
const leftovers: Meal = {
	id: 'leftovers',
	title: 'Leftovers night',
	date: dateKey(new Date()),
	time: '18:00',
	cookTimeMinutes: 20,
	status: 'planned',
	servingsPlanned: 2,
	baseServings: 2
};
const planned: Meal = { ...leftovers, id: 'planned', title: 'Planned meal' };
const props = {
	meals: [leftovers],
	recipes: [myMenuRecipes[0]!],
	initialUiState: {
		scheduleMode: 'multi-day' as const,
		scheduleAnchorDate: dateKey(new Date()),
		dailyScroll: null
	}
};
/** Fails the first time, like a full disk that someone then clears. */
const failsOnce = <Result>(result: Result) =>
	vi
		.fn<(...input: unknown[]) => Promise<Result>>()
		.mockRejectedValueOnce(
			new LocalQuotaExceededError({ operation: 'save', message: 'For developers only.' })
		)
		.mockImplementation(async () => result);
const problem = page.getByRole('dialog').getByRole('alert');
const addMeal = () => page.getByRole('button', { name: 'Add meal' }).last().click();

test('a new recipe that could not be saved stays in its editor', async () => {
	const oncreaterecipe = failsOnce(planned);
	await render(ScheduleDashboard, { ...props, oncreaterecipe });
	await addMeal();
	await page.getByRole('combobox').fill('Sunday thing');
	await page.getByRole('option', { name: 'New recipe: Sunday thing' }).click();
	await page.getByLabelText('Description').fill('Chill overnight');
	const save = page.getByRole('button', { name: 'Save recipe' });
	await save.click();

	await expect.element(problem).toHaveTextContent(storageFull);
	await expect.element(page.getByLabelText('Description')).toHaveValue('Chill overnight');

	await save.click();
	await expect.element(page.getByRole('heading', { name: 'Planned meal' })).toBeVisible();
	expect(oncreaterecipe).toHaveBeenLastCalledWith(
		expect.objectContaining({ title: 'Sunday thing', description: 'Chill overnight' }),
		'unchanged',
		undefined
	);
});

test('a recipe that could not be planned leaves the search open and says why', async () => {
	await render(ScheduleDashboard, { ...props, onplanrecipe: failsOnce(planned) });
	await addMeal();
	const field = page.getByRole('combobox');
	await field.fill(myMenuRecipes[0]!.title);
	await userEvent.keyboard('{Enter}');

	await expect.element(problem).toHaveTextContent(storageFull);
	await expect.element(field).toHaveValue(myMenuRecipes[0]!.title);
	await expect.element(field).toHaveFocus();

	await userEvent.keyboard('{Enter}');
	await expect.element(page.getByRole('heading', { name: 'Planned meal' })).toBeVisible();
	await expect.element(field).not.toBeInTheDocument();
});

test('a meal that could not be changed keeps what someone typed', async () => {
	const onmealchange = failsOnce(undefined);
	await render(ScheduleDashboard, { ...props, onmealchange });
	await page.getByRole('button', { name: 'Open Leftovers night' }).click();
	await page.getByLabelText('Meal name').fill('Soup night');
	await page.getByLabelText('Cook minutes').fill('45');
	const save = page.getByRole('button', { name: 'Save meal' });
	await save.click();

	await expect.element(problem).toHaveTextContent(storageFull);
	await expect.element(page.getByLabelText('Meal name')).toHaveValue('Soup night');
	await expect.element(page.getByLabelText('Cook minutes')).toHaveValue('45');

	await save.click();
	await expect.element(page.getByRole('button', { name: 'Open Soup night' })).toBeVisible();
});

test('a meal that could not be deleted stays, and the question says why', async () => {
	await render(ScheduleDashboard, { ...props, onmealdelete: failsOnce(undefined) });
	await page.getByRole('button', { name: 'Open Leftovers night' }).click();
	await page.getByRole('button', { name: 'Delete meal' }).click();
	const confirm = page.getByRole('button', { name: 'Delete meal' }).last();
	await confirm.click();
	await expect.element(problem).toHaveTextContent(storageFull);

	await confirm.click();
	await expect
		.element(page.getByRole('button', { name: 'Open Leftovers night' }))
		.not.toBeInTheDocument();
});
