import { expect, test } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';

import ScheduleDashboard from '$lib/components/dashboard/schedule-dashboard.svelte';
import { dateKey } from '$lib/components/dashboard/schedule-date.js';
import '../../src/routes/layout.css';

test('the schedule panel of a narrow window stays open while someone uses it', async () => {
	await page.viewport(390, 844);
	const today = dateKey(new Date());
	await render(ScheduleDashboard, {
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
		}
	});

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
