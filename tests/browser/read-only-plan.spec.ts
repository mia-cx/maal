import { expect, test } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';

import ScheduleDashboard from '$lib/components/dashboard/schedule-dashboard.svelte';
import { addDays, dateKey } from '$lib/components/dashboard/schedule-date.js';
import type { Meal } from '$lib/components/dashboard/schedule-types.js';
import '../../src/routes/layout.css';

const today = new Date();
const meal = (id: string, title: string, date?: string): Meal => ({
	id,
	title,
	date,
	time: date && '00:00',
	cookTimeMinutes: 0,
	status: 'planned',
	servingsPlanned: 2,
	baseServings: 2
});
const props = {
	meals: [
		meal('today', 'Tomato pasta', dateKey(today)),
		meal('later', 'Tacos', dateKey(addDays(today, 1))),
		meal('waiting', 'Chickpea curry')
	],
	initialUiState: {
		scheduleMode: 'multi-day' as const,
		scheduleAnchorDate: dateKey(today),
		dailyScroll: null
	}
};
const editing = [
	page.getByRole('button', { name: 'Add meal' }),
	page.getByRole('button', { name: 'Plan a meal' }),
	page.getByRole('button', { name: 'Check in' })
];
const openMeal = async () => {
	await page.getByRole('button', { name: 'Open Tomato pasta' }).click();
	await expect.element(page.getByRole('heading', { name: 'Tomato pasta' })).toBeVisible();
};

test('someone who may only read the plan opens its meals and finds nothing that changes them', async () => {
	const { rerender } = await render(ScheduleDashboard, props);
	for (const control of editing) await expect.element(control.first()).toBeVisible();
	await openMeal();
	await expect.element(page.getByRole('button', { name: 'Save meal' })).toBeVisible();
	await userEvent.keyboard('{Escape}');

	await rerender({ readOnly: true });
	for (const control of editing) await expect.element(control).not.toBeInTheDocument();
	await openMeal();
	await expect.element(page.getByRole('button', { name: 'Save meal' })).not.toBeInTheDocument();
	await expect.element(page.getByRole('button', { name: 'Delete' })).not.toBeInTheDocument();
});
