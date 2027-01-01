import { expect, test, type Page } from '@playwright/test';

test('enters the local-first meal plan through the shared shell', async ({ page }) => {
	await page.goto('/');
	await expect(page.getByRole('heading', { level: 1 })).toContainText('Meal planning built for');
	await expect(page.getByTestId('shared-app-shell')).toHaveCount(0);
	await page.getByRole('link', { name: 'Pricing' }).click();
	await expect(page.getByRole('heading', { name: 'Free on one device' })).toBeInViewport();
	await page.getByRole('main').getByRole('link', { name: 'Open the planner' }).first().click();

	await expect(page).toHaveURL(/\/plan$/);
	await expect(page).toHaveTitle('Meal plan · Maal');
	await expect(page.getByTestId('shared-app-shell')).toHaveCount(1);
	await expect(page.getByTestId('app-sidebar')).toHaveCount(1);
	const sidebar = page.getByTestId('app-sidebar');
	await expect(sidebar.getByText('Pantry', { exact: true }).locator('..')).toHaveAttribute(
		'aria-disabled',
		'true'
	);
	await expect(sidebar.getByText('Grocery list', { exact: true }).locator('..')).toHaveAttribute(
		'aria-disabled',
		'true'
	);
});

test('reading the homepage installs nothing on the device', async ({ page }) => {
	const databases = () =>
		page.evaluate(async () => (await indexedDB.databases()).map(({ name }) => name));
	await page.goto('/');
	// The headline takes turns once the page runs its scripts, so by now it looked for local data.
	const phrase = page.getByRole('radio', { checked: true });
	const first = await phrase.getAttribute('aria-label');
	await expect(phrase).not.toHaveAttribute('aria-label', first!, { timeout: 10_000 });
	expect(await databases()).toEqual([]);

	// The planner does make its database, so the check above looks in the right place.
	await page.goto('/plan');
	await expect.poll(databases).toHaveLength(1);
});

for (const path of ['/', '/legal/privacy']) {
	test(`the header lies flat on top of ${path} and floats once it scrolls`, async ({ page }) => {
		await page.goto(path);
		const header = page.locator('header').filter({ has: page.getByLabel('Maal home') });
		const pill = header.locator('.pill');
		const heading = page.getByRole('heading', { level: 1 });
		await expect(pill).toHaveCSS('opacity', '0');
		const before = (await heading.boundingBox())!;

		await page.mouse.move(600, 400);
		await page.mouse.wheel(0, 150);
		await expect(pill).not.toHaveCSS('opacity', '0');
		await page.mouse.wheel(0, 350);
		await expect(pill).toHaveCSS('opacity', '1');
		// The page only scrolled. Nothing in it made room for the header.
		await expect.poll(async () => (await heading.boundingBox())!.y).toBe(before.y - 500);

		await page.mouse.wheel(0, -500);
		await expect(pill).toHaveCSS('opacity', '0');
	});
}

test('the header goes on without its blur where frames come late', async ({ page }) => {
	// Every frame says that it came three times later than it did.
	await page.addInitScript(() => {
		const request = window.requestAnimationFrame.bind(window);
		window.requestAnimationFrame = (callback) => request((time) => callback(time * 3));
	});
	await page.goto('/');
	const band = page.locator('header .band').first();
	await expect(band).toBeVisible();
	await page.mouse.move(600, 400);
	await expect(async () => {
		await page.mouse.wheel(0, 20);
		await expect(band).toBeHidden({ timeout: 100 });
	}).toPass({ timeout: 10_000 });
});

test.describe('homepage demo on a phone', () => {
	test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });

	test('a swipe scrolls the tray and the page, and a long press lifts a plate', async ({
		page
	}) => {
		await page.goto('/');
		const client = await page.context().newCDPSession(page);
		/** One finger that goes down, waits, and moves in small steps. */
		const swipe = async (from: { x: number; y: number }, by: [number, number], holdMs = 0) => {
			const point = (part: number) => [{ x: from.x + by[0] * part, y: from.y + by[1] * part }];
			await client.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: point(0) });
			await page.waitForTimeout(holdMs);
			for (let step = 1; step <= 10; step += 1) {
				const touchPoints = point(step / 10);
				await client.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints });
				await page.waitForTimeout(16);
			}
			await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
		};
		const tray = page.locator('[data-meal-drop-kind="pool"]');
		const soup = page.locator('[data-meal-card-id="soup"]');
		const middleOf = async (card: typeof soup) => {
			const box = (await card.boundingBox())!;
			return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
		};
		await tray.evaluate((element) =>
			element.scrollIntoView({ block: 'center', behavior: 'instant' })
		);

		// The page keeps gliding after a swipe, so the long press goes first and the page swipe last.
		const scrollY = () => page.evaluate(() => window.scrollY);
		const before = await scrollY();
		await swipe(await middleOf(soup), [0, -220], 600);
		await expect(page.locator('[data-day-key] [data-meal-card-id="soup"]')).toHaveCount(1);
		expect(await scrollY()).toBe(before);

		const curry = page.locator('[data-meal-card-id="curry"]');
		const scroller = tray.locator('[data-drag-secondary-scroll]');
		await swipe(await middleOf(curry), [-120, 0]);
		await expect.poll(() => scroller.evaluate(({ scrollLeft }) => scrollLeft)).toBeGreaterThan(50);

		await swipe(await middleOf(page.locator('[data-meal-card-id="roast"]')), [0, -100]);
		await expect.poll(scrollY).toBeGreaterThan(before + 50);
	});
});

test('links all legal policies from the homepage footer', async ({ page }) => {
	await page.goto('/');
	const footer = page.getByRole('contentinfo');
	for (const [name, path] of [
		['Privacy Policy', '/legal/privacy'],
		['Terms of Use', '/legal/terms'],
		['Cookie Policy', '/legal/cookies']
	]) {
		await expect(footer.getByRole('link', { name })).toHaveAttribute('href', path);
	}
});

test('keeps the public legal policy index and privacy page available', async ({ page }) => {
	await page.goto('/legal');
	await page
		.getByRole('listitem')
		.getByRole('link', { name: 'Privacy Policy', exact: true })
		.click();
	await expect(page).toHaveURL(/\/legal\/privacy$/);
	await expect(page.getByRole('heading', { name: 'Privacy Policy' })).toBeVisible();
});

test('links from legal pages to the live pricing section', async ({ page }) => {
	await page.goto('/legal');
	await expect(page.locator('a[href$="#features"], a[href$="#how-it-works"]')).toHaveCount(0);
	await page.getByRole('contentinfo').getByRole('link', { name: 'Pricing' }).click();
	await expect(page).toHaveURL(new URL('/#pricing', page.url()).href);
	await expect(page.getByRole('heading', { name: 'Free on one device' })).toBeInViewport();
});

test.describe('the terms before startup', () => {
	test.use({ locale: 'en-US', serviceWorkers: 'block' });

	const entry = '**/_app/immutable/entry/start.*.js';

	const holdScripts = async (page: Page) => {
		const scripts = Promise.withResolvers<void>();
		const requested = page.waitForRequest(entry);
		await page.route(entry, async (route) => {
			await scripts.promise;
			await route.continue();
		});
		await page.goto('/legal/terms', { waitUntil: 'domcontentloaded' });
		await requested;
		return scripts.resolve;
	};

	test('the terms are readable before the app loads', async ({ page }) => {
		const release = await holdScripts(page);
		await expect(page.getByRole('heading', { name: 'What a plan covers' })).toBeVisible();
		release();
	});

	test('a reader who chose Dutch sees Dutch from the first frame', async ({ page }) => {
		await page.addInitScript(() => {
			localStorage.setItem('maal:language', 'nl');
			const check = () => {
				const heading = document.querySelector('h1');
				if (heading?.checkVisibility({ visibilityProperty: true })) {
					document.documentElement.dataset.firstHeading = heading.innerText;
					return;
				}
				requestAnimationFrame(check);
			};
			requestAnimationFrame(check);
		});
		const release = await holdScripts(page);
		await expect(page.locator('h1')).toHaveText('Terms of Use');
		await expect(page.locator('h1')).toBeHidden();
		release();
		await expect(page.locator('html')).toHaveAttribute('data-first-heading', 'Gebruiksvoorwaarden');
		await expect(
			page.getByRole('heading', { name: 'Wat je met een abonnement kunt' })
		).toBeVisible();
	});

	test('the server’s copy remains readable if the scripts fail', async ({ page }) => {
		await page.addInitScript(() => localStorage.setItem('maal:language', 'nl'));
		await page.route(entry, (route) => route.abort());
		await page.goto('/legal/terms');
		await expect(page.getByRole('heading', { name: 'What a plan covers' })).toBeVisible();
	});
});

test('legal pages remember the chosen language even on a direct visit', async ({ page }) => {
	await page.goto('/nl/');
	// Wait for the homepage to remember the language before following the link.
	await expect(page.locator('.home')).toHaveAttribute('style', /--arrow/);
	await page.getByRole('link', { name: 'Privacybeleid' }).click();
	await expect(page).toHaveURL(/\/legal\/privacy$/);
	await page.getByRole('link', { name: 'Terug naar de homepage' }).click();
	await expect(page).toHaveURL(/\/nl\/$/);
	await page.reload();
	await expect(page.getByRole('heading', { level: 1 })).toContainText('De maaltijdplanner voor');

	// The English homepage has its own language, even on a device that remembers Dutch.
	await page.goto('/');
	await expect(page.locator('.home')).toHaveAttribute('style', /--arrow/);
	await page.getByRole('link', { name: 'Privacy Policy' }).click();
	await expect(page.getByRole('heading', { name: 'Wie verantwoordelijk is' })).toBeVisible();
	await page.getByRole('contentinfo').getByRole('link', { name: 'Gebruiksvoorwaarden' }).click();
	await expect(page.getByRole('heading', { name: 'Wat je met een abonnement kunt' })).toBeVisible();
	await page.getByRole('link', { name: 'Terug naar de homepage' }).click();
	await expect(page).toHaveURL(/\/nl\/$/);

	// The server sees English, but the device remembers Dutch.
	await page.goto('/legal/privacy');
	await expect(page.locator('html')).toHaveAttribute('lang', 'nl');
	await expect(page.getByRole('heading', { name: 'Wie verantwoordelijk is' })).toBeVisible();
	await page.getByRole('link', { name: 'Terug naar de homepage' }).click();
	await expect(page).toHaveURL(new URL('/nl/', page.url()).href);
});

test('a policy read in Swedish reopens in Swedish offline', async ({ page, context }) => {
	await page.goto('/sv/plan');
	await page.evaluate(async () => navigator.serviceWorker.ready.then(() => undefined));
	await expect
		.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller)))
		.toBe(true);

	await page.goto('/legal/terms');
	const terms = page.getByRole('heading', { name: 'Din ångerrätt' });
	await expect(terms).toBeVisible();
	await context.setOffline(true);
	await page.reload();
	await expect(terms).toBeVisible();
});

test('keeps previews unavailable and opens signed-out onboarding', async ({ page }) => {
	for (const path of ['/pantry', '/groceries']) {
		await page.goto(path);
		await expect(page.getByRole('heading', { name: 'This page isn’t available' })).toBeVisible();
	}
	await page.goto('/onboarding');
	await expect(page).toHaveTitle('Set up your household · Maal');
	await expect(page.getByRole('link', { name: 'Sign in' })).toHaveAttribute(
		'href',
		/^\/api\/auth-slots\/[0-9a-f]{32}\/authorize\?purpose=add-profile&returnTo=%2Fonboarding$/
	);
});

test('serves localized landing pages and reciprocal search metadata without JavaScript', async ({
	browser
}) => {
	const context = await browser.newContext({ javaScriptEnabled: false });
	const page = await context.newPage();
	await page.goto('/');
	await expect(page.locator('html')).toHaveAttribute('lang', 'en');
	// The server draws the sections one by one. A shared ID gives a list another list's name.
	const ids = await page.locator('[id]').evaluateAll((nodes) => nodes.map(({ id }) => id));
	expect(ids.filter((id, index) => ids.indexOf(id) !== index)).toEqual([]);
	await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', 'https://maal.is/');
	await expect(page.locator('meta[property="og:image"]')).toHaveAttribute(
		'content',
		'https://maal.is/social.png'
	);
	await expect(page.locator('meta[name="twitter:card"]')).toHaveAttribute(
		'content',
		'summary_large_image'
	);
	const schema = JSON.parse(
		(await page.locator('script[type="application/ld+json"]').textContent())!
	);
	expect(schema['@graph']).toEqual([
		expect.objectContaining({ '@type': 'Organization' }),
		expect.objectContaining({
			'@type': 'SoftwareApplication',
			offers: [expect.objectContaining({ price: 0 })]
		})
	]);
	await expect(page.locator('link[rel="alternate"][hreflang]')).toHaveCount(11);
	const dutchUrl = 'https://maal.is/nl/';
	await expect(page.locator('link[hreflang="nl"]')).toHaveAttribute('href', dutchUrl);
	await page.getByRole('link', { name: 'Nederlands' }).click();
	await expect(page).toHaveURL(/\/nl\/$/);
	await expect(page.locator('html')).toHaveAttribute('lang', 'nl');
	await expect(page.getByRole('heading', { level: 1 })).toContainText('De maaltijdplanner voor');
	await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', dutchUrl);
	for (const language of ['en', 'x-default']) {
		await expect(page.locator(`link[hreflang="${language}"]`)).toHaveAttribute(
			'href',
			'https://maal.is/'
		);
	}
	await page.getByRole('link', { name: 'English' }).click();
	await expect(page).toHaveURL(new URL('/', page.url()).href);
	await expect(page.locator('html')).toHaveAttribute('lang', 'en');
	await context.close();
});

test('serves only localized public URLs in the sitemap and discourages preview indexing', async ({
	request
}) => {
	const sitemap = await request.get('/sitemap.xml');
	expect(sitemap.ok()).toBe(true);
	expect(sitemap.headers()['content-type']).toContain('application/xml');
	const xml = await sitemap.text();
	expect(xml.match(/<loc>/g)).toHaveLength(10);
	expect(xml).toContain('<loc>https://maal.is/nl/</loc>');
	expect(xml).toContain('hreflang="x-default" href="https://maal.is/"');
	expect(xml).not.toContain('/plan');
	const robots = await request.get('/robots.txt');
	expect(await robots.text()).toBe('User-agent: *\nAllow: /\n');
	expect(robots.headers()['x-robots-tag']).toBe('noindex');
	expect((await request.get('/')).headers()['x-robots-tag']).toBe('noindex');
	const plan = await request.get('/plan');
	expect(await plan.text()).toContain('<meta name="robots" content="noindex"');
	expect((await request.get('/social.png')).ok()).toBe(true);
});

test('keeps the old auth callback redirect from the homepage', async ({ request }) => {
	const query = '?authSlot=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa&authStatus=authenticated';
	const response = await request.get(`/${query}`, { maxRedirects: 0 });
	expect(response.status()).toBe(307);
	expect(response.headers().location).toBe(`/plan${query}`);
});
