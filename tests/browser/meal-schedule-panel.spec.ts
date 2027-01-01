import type { ComponentProps } from 'svelte';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';

import ScheduleDashboard from '$lib/components/dashboard/schedule-dashboard.svelte';
import { dateKey } from '$lib/components/dashboard/schedule-date.js';
import type { MealCheckInPayload } from '$lib/components/dashboard/schedule-types.js';
import '../../src/routes/layout.css';

// Always noon, or a meal of 00:20 can't be checked in yet when the tests run just after midnight.
beforeEach(() => {
	vi.useFakeTimers({ toFake: ['Date'], now: new Date().setHours(12, 0, 0, 0) });
});
afterEach(() => {
	vi.useRealTimers();
});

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

test('the tray only says that it is empty once the meals were read', async () => {
	const { rerender } = await renderPlan({ meals: [], mealsRead: false });
	const hint = page.getByText('Add meals here and pick a day later');
	await expect.element(page.getByRole('heading', { name: 'No day yet' })).toBeVisible();
	await expect.element(hint).not.toBeInTheDocument();

	await rerender({ mealsRead: true });
	await expect.element(hint).toBeVisible();
});

test('on a phone, the tray keeps its height when the meals arrive', async () => {
	await page.viewport(360, 780);
	const { rerender } = await renderPlan({ meals: [], mealsRead: false });
	const tray = page.getByRole('region', { name: 'No day yet' });
	const height = () => tray.element().getBoundingClientRect().height;
	await expect.element(tray).toBeVisible();
	const reserved = height();

	await rerender({ mealsRead: true });
	await expect.element(page.getByText('Add meals here and pick a day later')).toBeVisible();
	expect(height()).toBe(reserved);

	await rerender({ meals: [{ id: 'undated', title: 'Tomato pasta', status: 'planned' }] });
	await expect.element(page.getByRole('button', { name: 'Open Tomato pasta' })).toBeVisible();
	expect(height()).toBe(reserved);
});

test('the date picker starts its weeks on the day the household chose', async () => {
	const { rerender } = await renderPlan({ weekStartsOn: 'monday' });
	await page.getByRole('button', { name: 'Open Tomato pasta' }).click();
	await page.getByRole('dialog').getByRole('button', { name: '18:10–18:30' }).click();
	const firstDay = page.getByRole('gridcell').getByRole('button').first();
	await expect.element(firstDay).toHaveAccessibleName(/^Monday/);

	await rerender({ weekStartsOn: 'sunday' });
	await expect.element(firstDay).toHaveAccessibleName(/^Sunday/);
});

test('every view, the open meal and the check-in use the household’s own time', async () => {
	await page.viewport(1280, 900);
	const today = dateKey(new Date());
	const meals = [
		{
			id: 'today',
			title: 'Tomato pasta',
			date: today,
			time: '00:20',
			cookTimeMinutes: 20,
			adjustedCookTimeMinutes: 35,
			status: 'planned' as const,
			plannedCookWorkosUserId: 'user_alice'
		}
	];
	for (const scheduleMode of ['daily', 'multi-day'] as const) {
		const { unmount } = await renderPlan({
			meals,
			initialUiState: { scheduleMode, scheduleAnchorDate: today, dailyScroll: null }
		});
		await expect.element(page.getByText('23:45').first()).toBeVisible();
		await expect.element(page.getByText('35 min').first()).toBeVisible();
		await unmount();
	}

	await renderPlan({
		meals,
		currentUserId: 'user_alice',
		onmealcheckin: async ({ meal }) => meal
	});
	await page.getByRole('button', { name: 'Open Tomato pasta' }).click();
	const dialog = page.getByRole('dialog', { name: 'Tomato pasta' });
	await expect.element(dialog.getByRole('button', { name: '23:45–00:20' })).toBeVisible();
	await expect.element(dialog.getByText('In your household: 35 min')).toBeVisible();
	await userEvent.keyboard('{Escape}');
	await page.getByRole('button', { name: 'Check in' }).first().click();
	await expect.element(page.getByLabelText('Cooking time (minutes)')).toHaveValue('35');
});

test('the open meal shows one time when the household takes as long as the recipe says', async () => {
	await renderPlan({
		meals: [
			{
				id: 'today',
				title: 'Tomato pasta',
				date: dateKey(new Date()),
				time: '18:30',
				cookTimeMinutes: 20,
				adjustedCookTimeMinutes: 20,
				status: 'planned'
			}
		]
	});
	await page.getByRole('button', { name: 'Open Tomato pasta' }).click();
	const dialog = page.getByRole('dialog', { name: 'Tomato pasta' });
	await expect.element(dialog.getByText('20 min', { exact: true })).toBeVisible();
	await expect.element(dialog.getByText('In your household')).not.toBeInTheDocument();
});

test('the start time of the open meal follows a new cooking time, and typed times stay', async () => {
	const mealTaking = (minutes: number) => ({
		id: 'today',
		title: 'Tomato pasta',
		date: dateKey(new Date()),
		time: '18:30',
		cookTimeMinutes: 20,
		adjustedCookTimeMinutes: minutes,
		status: 'planned' as const
	});
	const { rerender } = await renderPlan({ meals: [mealTaking(25)] });
	await page.getByRole('button', { name: 'Open Tomato pasta' }).click();
	await page.getByRole('dialog').getByRole('button', { name: '18:05–18:30' }).click();
	const startCooking = page.getByLabelText('Start cooking');
	const startEating = page.getByLabelText('Start eating');
	await startEating.fill('19:00');
	await expect.element(startCooking).toHaveValue('18:35');

	await rerender({ meals: [mealTaking(40)] });
	await expect.element(startCooking).toHaveValue('18:20');
	await expect.element(startEating).toHaveValue('19:00');

	await startCooking.fill('17');
	await rerender({ meals: [mealTaking(50)] });
	await expect.element(page.getByText('In your household: 50 min')).toBeInTheDocument();
	await expect.element(startCooking).toHaveValue('17');
	await startCooking.fill('17:00');
	await expect.element(startEating).toHaveValue('17:50');
});

test('a skipped meal is saved without the cooking time the form filled in', async () => {
	const saved: MealCheckInPayload[] = [];
	await renderPlan({
		meals: [
			{
				id: 'today',
				title: 'Tomato pasta',
				date: dateKey(new Date()),
				time: '00:20',
				cookTimeMinutes: 20,
				adjustedCookTimeMinutes: 35,
				status: 'planned',
				plannedCookWorkosUserId: 'user_alice'
			}
		],
		currentUserId: 'user_alice',
		onmealcheckin: async (payload) => {
			saved.push(payload);
			return payload.meal;
		}
	});
	await page.getByRole('button', { name: 'Check in' }).first().click();
	await expect.element(page.getByLabelText('Cooking time (minutes)')).toHaveValue('35');
	await page.getByRole('button', { name: 'Skipped' }).click();
	await page.getByRole('button', { name: 'Save check-in' }).click();
	await expect.poll(() => saved).toMatchObject([{ cooked: false, cookTime: undefined }]);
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
