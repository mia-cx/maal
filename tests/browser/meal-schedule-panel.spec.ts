import type { ComponentProps } from 'svelte';
import { expect, test } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';

import ScheduleDashboard from '$lib/components/dashboard/schedule-dashboard.svelte';
import { dateKey } from '$lib/components/dashboard/schedule-date.js';
import '../../src/routes/layout.css';

const renderPlan = (props: Partial<ComponentProps<typeof ScheduleDashboard>> = {}) => {
	const today = dateKey(new Date());
	return render(ScheduleDashboard, {
		meals: [
			{
				id: 'today',
				title: 'Tomato pasta',
				date: today,
				time: '18:30',
				cookTimeMinutes: 20,
				status: 'planned' as const,
				servingsPlanned: 2,
				baseServings: 2
			}
		],
		initialUiState: {
			scheduleMode: 'multi-day' as const,
			scheduleAnchorDate: today,
			dailyScroll: null
		},
		...props
	});
};

test('the date picker starts its weeks on the day the household chose', async () => {
	const { rerender } = await renderPlan({ weekStartsOn: 'monday' });
	await page.getByRole('button', { name: 'Open Tomato pasta' }).click();
	await page.getByRole('dialog').getByRole('button', { name: '18:10–18:30' }).click();
	const firstDay = page.getByRole('gridcell').getByRole('button').first();
	await expect.element(firstDay).toHaveAccessibleName(/^Monday/);

	await rerender({ weekStartsOn: 'sunday' });
	await expect.element(firstDay).toHaveAccessibleName(/^Sunday/);
});

test('D asks to delete the open meal, and leaves the plan behind it alone', async () => {
	const modes: string[] = [];
	await renderPlan({
		onmealdelete: () => {},
		onuistatechange: ({ scheduleMode }) => void modes.push(scheduleMode)
	});
	await page.getByRole('button', { name: 'Open Tomato pasta' }).click();
	await expect.element(page.getByRole('dialog', { name: 'Tomato pasta' })).toBeVisible();
	await userEvent.keyboard('d');
	await expect.element(page.getByRole('button', { name: 'Keep meal' })).toBeVisible();
	expect(modes).not.toContain('daily');
});

test('the schedule panel of a narrow window stays open while someone uses it', async () => {
	await page.viewport(390, 844);
	await renderPlan();

	await page.getByRole('button', { name: 'Open Tomato pasta' }).click();
	await page.getByRole('dialog').getByRole('button', { name: '18:10–18:30' }).click();
	const panel = page.getByRole('dialog', { name: 'Schedule meal' });
	await panel.getByRole('button', { name: 'Cook' }).click();
	await expect.element(page.getByPlaceholder('Search cooks…')).toBeVisible();
	await expect.element(panel).toBeVisible();

	await panel.getByRole('button', { name: 'Done' }).click();
	await expect.element(panel).not.toBeInTheDocument();
	await expect.element(page.getByRole('dialog', { name: 'Tomato pasta' })).toBeVisible();
});
