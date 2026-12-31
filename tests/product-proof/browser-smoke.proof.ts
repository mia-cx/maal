import { expect, test } from '@playwright/test';

test('@browser-smoke starts, reopens offline, and enters recovery without content traffic', async ({
	context,
	page
}) => {
	const contentRequests: string[] = [];
	const pageErrors: string[] = [];
	page.on('pageerror', (error) => pageErrors.push(error.message));
	page.on('request', (request) => {
		if (
			/\/api\/(?:sync|recipes\/import|billing|auth|auth-slots)|\/mcp(?:\/|$)/.test(request.url())
		) {
			contentRequests.push(request.url());
		}
	});

	await page.goto('/plan');
	await expect(page).toHaveTitle('Meal plan · Maal');
	await page.evaluate(async () => navigator.serviceWorker.ready.then(() => undefined));
	await expect(page.getByText('Maal update ready')).toHaveCount(0);
	await page.reload();
	await expect
		.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller)))
		.toBe(true);

	await context.setOffline(true);
	await page.reload({ waitUntil: 'domcontentloaded' });
	await expect(page).toHaveTitle('Meal plan · Maal');
	await expect(page.getByText(/Sign in to plan your meals|Opening Maal/)).toBeVisible();
	await context.setOffline(false);

	await page.goto('/recovery');
	await expect(page.getByRole('heading', { name: 'First, save what Maal can read' })).toBeVisible();
	await expect(page.getByText('Maal update ready')).toHaveCount(0);
	expect(contentRequests).toEqual([]);
	expect(pageErrors).toEqual([]);
});
