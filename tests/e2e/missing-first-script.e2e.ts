import { expect, test, type Page } from '@playwright/test';

// The browser's own cache and a worker from an earlier visit would both hide a missing file.
test.use({ serviceWorkers: 'block', locale: 'nl-BE' });

const notOpened = /^Maal kan nu niet openen/;
const tryAgain = (page: Page) => page.getByRole('button', { name: 'Opnieuw proberen' });

/** Answers 404 for a script until `restore`, like a server that doesn't have the new version yet. */
const loseScript = async (page: Page, script: string) => {
	let missing = true;
	let requests = 0;
	let visits = 0;
	page.on('request', (request) => {
		if (request.isNavigationRequest()) visits += 1;
	});
	await page.route(`**/_app/immutable/${script}`, (route) => {
		requests += 1;
		return missing ? route.fulfill({ status: 404 }) : route.continue();
	});
	return {
		restore: () => (missing = false),
		requests: () => requests,
		visits: () => visits
	};
};

for (const { path, script, without, opened } of [
	{
		path: '/plan',
		script: 'entry/start.*.js',
		without: 'an empty page',
		opened: (page: Page) => page.getByTestId('shared-app-shell')
	},
	{
		path: '/plan',
		script: 'nodes/2.*.js',
		without: 'an error',
		opened: (page: Page) => page.getByTestId('shared-app-shell')
	},
	{
		path: '/onboarding',
		script: 'entry/start.*.js',
		without: 'an empty page',
		opened: (page: Page) => page.getByRole('main')
	}
]) {
	test(`${path} opens by itself once ${script} is there, instead of ${without}`, async ({
		page
	}) => {
		const file = await loseScript(page, script);
		await page.goto(path);
		await expect.poll(file.requests).toBeGreaterThan(0);
		setTimeout(file.restore, 10_000);

		await expect(opened(page)).toBeVisible({ timeout: 25_000 });
		await expect(page.getByText(notOpened)).toHaveCount(0);
		const visits = file.visits();
		// Opened is opened: whoever types something now keeps it.
		await page.waitForTimeout(3000);
		expect(file.visits()).toBe(visits);
	});
}

// Without the root layout, SvelteKit replaces the whole page with an error of its own.
for (const script of ['entry/start.*.js', 'nodes/0.*.js']) {
	test(`without ${script} for good, the planner says so and stops reloading`, async ({ page }) => {
		await page.clock.install();
		const file = await loseScript(page, script);
		await page.goto('/plan');
		await expect
			.poll(
				async () => {
					await page.clock.fastForward(5000).catch(() => {}); // The page may reload meanwhile.
					return file.visits();
				},
				{ intervals: [200], timeout: 20_000 }
			)
			.toBe(6);
		await expect.poll(file.requests).toBeGreaterThanOrEqual(6);
		await expect(page.getByRole('alert')).toHaveText(notOpened);
		await page.clock.fastForward('10:00');
		await expect(tryAgain(page)).toBeInViewport();
		expect(file.visits()).toBe(6);

		file.restore();
		await tryAgain(page).click();
		await expect(page.getByTestId('shared-app-shell')).toBeVisible();
		await expect(page.getByText(notOpened)).toHaveCount(0);
	});
}

test('the homepage never reloads while someone reads it', async ({ page }) => {
	await page.clock.install();
	const file = await loseScript(page, 'entry/start.*.js');
	await page.goto('/');
	await expect.poll(file.requests).toBeGreaterThan(0);
	await page.clock.fastForward('10:00');

	await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
	await expect(page.getByRole('alert')).toHaveCount(0);
	expect(file.visits()).toBe(1);
});
