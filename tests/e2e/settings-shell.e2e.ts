import { expect, test, type Page } from '@playwright/test';

import { holdSlotReads, isSlotRead } from './slot-reads';

const householdId = 'org_canal_kitchen';
const timestamp = '2026-08-21T12:00:00.000Z';

const resetDatabase = async () => {
	await new Promise<void>((resolve, reject) => {
		const request = indexedDB.deleteDatabase('maal-v2:production');
		request.onerror = () => reject(request.error);
		request.onsuccess = () => resolve();
	});
};

const seedSettings = async (paid: boolean) => {
	const databaseName = 'maal-v2:production';
	const profileId = '01990c69-7f00-7000-8000-000000000074';
	const householdId = 'org_canal_kitchen';
	const timestamp = '2026-08-21T12:00:00.000Z';
	const database = await new Promise<IDBDatabase>((resolve, reject) => {
		const request = indexedDB.open(databaseName);
		request.onerror = () => reject(request.error);
		request.onsuccess = () => resolve(request.result);
	});
	const stores = [
		'profiles',
		'authSlots',
		'households',
		'memberships',
		'billingCapabilities',
		'uiState'
	];
	const transaction = database.transaction(stores, 'readwrite');
	transaction.objectStore('profiles').put({
		profileId,
		workosUserId: 'user_alice',
		displayName: 'Alice de Vries',
		email: 'alice@example.test',
		profilePictureUrl: null,
		locale: 'en-NL',
		timezone: 'Europe/Amsterdam',
		pinSalt: null,
		pinVerifier: null,
		lockPolicy: 'none',
		lastUsedAt: timestamp,
		authState: 'authenticated'
	});
	transaction.objectStore('authSlots').put({
		authSlotId: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
		profileId,
		workosUserId: 'user_alice',
		sessionState: 'authenticated',
		lastRefreshedAt: timestamp,
		lastVerifiedAt: timestamp,
		nextRetryAt: null,
		retryCount: 0
	});
	transaction.objectStore('households').put({
		schemaVersion: 1,
		revision: 1,
		createdAt: timestamp,
		updatedAt: timestamp,
		deletedAt: null,
		conflictClocks: {},
		householdId,
		name: 'Canal kitchen',
		locale: 'en-NL',
		timezone: 'Europe/Amsterdam',
		weekStartsOn: 1,
		defaultPlannedYield: 4,
		preferredDinnerTime: '18:30',
		stalenessThresholdMinutes: 180,
		createdByUserId: 'user_alice',
		deletionState: 'active',
		localOnly: false
	});
	transaction.objectStore('memberships').put({
		membershipId: 'membership_alice',
		householdId,
		workosUserId: 'user_alice',
		roleSlug: 'admin',
		permissions: ['households:write', 'recipes:read', 'recipes:write', 'meals:read', 'meals:write'],
		status: 'active',
		directoryManaged: false,
		workosCreatedAt: timestamp,
		lastVerifiedAt: timestamp,
		updatedAt: timestamp,
		detachedAt: null,
		denialCode: null,
		source: 'workos'
	});
	if (paid) {
		transaction.objectStore('billingCapabilities').put({
			householdId,
			state: 'enabled',
			stripeStatus: 'active',
			subscriberUserId: 'user_alice',
			stripePriceId: 'price_monthly',
			currentPeriodEnd: '2026-09-21T12:00:00.000Z',
			interruptionStartedAt: null,
			graceUntil: null,
			validUntil: '2026-09-21T12:00:00.000Z',
			cancelAtPeriodEnd: false,
			stale: false,
			source: 'stripe-d1'
		});
	}
	transaction.objectStore('uiState').put({ key: 'activeProfileId', value: profileId });
	transaction.objectStore('uiState').put({
		key: `activeHouseholdId:${profileId}`,
		value: householdId
	});
	await new Promise<void>((resolve, reject) => {
		transaction.oncomplete = () => resolve();
		transaction.onerror = () => reject(transaction.error);
	});
	database.close();
};

const seed = async (page: Page, paid = false) => {
	await holdSlotReads(page);
	await page.route('**/api/auth-slots/*/referrals', (route) =>
		route.fulfill({ json: { code: 'ABCDEFGH2345', joined: ['Bram de Vries'], waiting: 1 } })
	);
	await page.goto('/');
	await page.evaluate(resetDatabase);
	await page.goto('/plan');
	await expect
		.poll(() =>
			page.evaluate(async () =>
				(await indexedDB.databases()).some(
					(candidate) => candidate.name === 'maal-v2:production' && candidate.version === 30
				)
			)
		)
		.toBe(true);
	await page.evaluate(seedSettings, paid);
	await page.reload();
	await expect(page.getByTestId('shared-app-shell')).toHaveCount(1);
};

const keyRecord = {
	id: 'key_settings',
	label: 'Kitchen agent',
	preset: 'read_only_planner',
	grantMode: 'selected',
	scopes: ['households:read', 'recipes:read', 'meals:read'],
	selectedHouseholdIds: [householdId],
	createdAt: timestamp,
	expiresAt: null,
	revokedAt: null,
	lastUsedAt: null,
	householdScope: { kind: 'households', householdIds: [householdId] }
};

test('opens the standalone onboarding form from the retained profile and household', async ({
	page
}) => {
	await seed(page);
	await page.goto('/onboarding');
	await expect(page).toHaveURL(/\/plan$/);
	await page.goto('/onboarding?new=1');
	await expect(page.getByRole('heading', { name: 'Set up your household' })).toBeVisible();
	await expect(page.getByRole('textbox', { name: 'Household name' })).toHaveValue(
		'Alice de Vries’s kitchen'
	);
	const inviteCode = page.getByPlaceholder('Paste an invite code', { exact: true });
	await expect(inviteCode).toHaveCSS('text-transform', 'none');
	await expect(inviteCode).toHaveCSS(
		'font-family',
		await page.getByRole('textbox', { name: 'Household name' }).evaluate((input) => {
			return getComputedStyle(input).fontFamily;
		})
	);
	await expect(page.getByRole('button', { name: 'Create household', exact: true })).toBeEnabled();
	await expect(page.getByRole('link', { name: 'Back to meal plan' })).toHaveAttribute(
		'href',
		'/plan'
	);

	const creation = page.waitForRequest(
		(request) =>
			request.method() === 'POST' && new URL(request.url()).pathname.endsWith('/households')
	);
	await page.getByRole('button', { name: 'Create household', exact: true }).click();
	expect((await creation).postDataJSON()).not.toHaveProperty('startTrial');
});

test('opens local account and MCP settings in the shared shell without charging free content use', async ({
	page
}) => {
	const apiRequests: string[] = [];
	page.on('request', (request) => {
		const { pathname } = new URL(request.url());
		// Everyone with an account has an invite link, also without a plan.
		if (pathname.startsWith('/api/') && !pathname.endsWith('/referrals') && !isSlotRead(request)) {
			apiRequests.push(request.url());
		}
	});
	await seed(page);

	await page.getByRole('button', { name: /Alice de Vries alice@example\.test/ }).click();
	await page.getByRole('menuitem', { name: 'Settings' }).click();
	await expect(page).toHaveURL(/\/plan\?settings=account$/);
	await expect(page.getByRole('heading', { name: 'Settings' })).toBeVisible();
	await expect(
		page.getByRole('dialog').getByText('Profiles on this device', { exact: true })
	).toBeVisible();
	await expect(page.getByTestId('shared-app-shell')).toHaveCount(1);

	await page.getByRole('button', { name: 'MCP keys' }).click();
	await expect(page.getByText('Requires a paid plan')).toBeVisible();
	expect(apiRequests).toEqual([]);
});

test('manages a paid MCP key while keeping its raw secret out of IndexedDB', async ({ page }) => {
	const methods: string[] = [];
	await page.route('**/api/auth-slots/*/mcp-keys', async (route) => {
		const method = route.request().method();
		methods.push(method);
		if (method === 'GET') {
			await route.fulfill({ json: { keys: [] } });
			return;
		}
		if (method === 'POST') {
			await route.fulfill({ status: 201, json: { key: 'mk_secret_once', record: keyRecord } });
			return;
		}
		await route.abort();
	});
	await seed(page, true);
	await page.goto('/settings/mcp');
	await expect(page).toHaveURL(/\/plan\?settings=mcp$/);
	await expect(page.getByText('MCP server address')).toBeVisible();
	await page.getByRole('button', { name: 'Create MCP key' }).click();
	await page.getByLabel('Label').fill('Kitchen agent');
	await page.getByRole('button', { name: 'Create MCP key' }).last().click();
	await expect(page.getByText('mk_secret_once')).toBeVisible();
	await expect
		.poll(() =>
			page.evaluate(async () => {
				const database = await new Promise<IDBDatabase>((resolve, reject) => {
					const request = indexedDB.open('maal-v2:production');
					request.onerror = () => reject(request.error);
					request.onsuccess = () => resolve(request.result);
				});
				const records = await new Promise<unknown[]>((resolve, reject) => {
					const request = database
						.transaction('mcpKeySummaries')
						.objectStore('mcpKeySummaries')
						.getAll();
					request.onerror = () => reject(request.error);
					request.onsuccess = () => resolve(request.result);
				});
				database.close();
				return JSON.stringify(records);
			})
		)
		.not.toContain('mk_secret_once');
	await page.getByRole('button', { name: 'Close' }).click();
	await page.goto('/settings/mcp');
	await expect(page.getByText('mk_secret_once')).toHaveCount(0);
	expect(methods).toEqual(['GET', 'POST']);
});

test('forgets a new MCP key when Back closes the settings', async ({ page }) => {
	await page.route('**/api/auth-slots/*/mcp-keys', (route) =>
		route.request().method() === 'POST'
			? route.fulfill({ status: 201, json: { key: 'mk_secret_once', record: keyRecord } })
			: route.fulfill({ json: { keys: [] } })
	);
	await seed(page, true);
	const openMcpSettings = async () => {
		await page.getByRole('button', { name: 'Alice de Vries' }).click();
		await page.getByRole('menuitem', { name: 'Settings' }).click();
		await page.getByRole('button', { name: 'MCP keys' }).click();
		await expect(page.getByText('MCP server address')).toBeVisible();
	};
	await openMcpSettings();
	await page.getByRole('button', { name: 'Create MCP key' }).click();
	await page.getByLabel('Label').fill('Kitchen agent');
	await page.getByRole('button', { name: 'Create MCP key' }).last().click();
	await expect(page.getByText('mk_secret_once')).toBeVisible();

	await page.goBack();
	await expect(page.getByRole('dialog')).toHaveCount(0);

	await openMcpSettings();
	await expect(page.getByText('Kitchen agent')).toBeVisible();
	await expect(page.getByText('mk_secret_once')).toHaveCount(0);
	await expect(page.getByText(/Copy this MCP key now/)).toHaveCount(0);
});

test('a new household from one that is only on this device starts with signing in, when signed out', async ({
	page
}) => {
	await seed(page);
	await page.goto('/manifest.webmanifest');
	await page.evaluate(async () => {
		const database = await new Promise<IDBDatabase>((resolve, reject) => {
			const request = indexedDB.open('maal-v2:production');
			request.onerror = () => reject(request.error);
			request.onsuccess = () => resolve(request.result);
		});
		const transaction = database.transaction(['households', 'authSlots', 'profiles'], 'readwrite');
		const change = (store: string, changes: object) => {
			const records = transaction.objectStore(store);
			const read = records.getAll();
			read.onsuccess = () =>
				read.result.forEach((record) => records.put({ ...record, ...changes }));
		};
		change('households', { localOnly: true });
		change('authSlots', { sessionState: 'revoked' });
		change('profiles', { authState: 'signedOut' });
		await new Promise((resolve) => (transaction.oncomplete = resolve));
		database.close();
	});

	await page.goto('/household');
	const signIn = /\/authorize\?purpose=add-profile&returnTo=%2Fonboarding%3Fnew%3D1$/;
	await expect(page.getByRole('link', { name: 'New household' })).toHaveAttribute('href', signIn);
	// Back from signing in, before the new session is stored, it waits there instead of leaving.
	await page.goto('/onboarding?new=1');
	await expect(page.getByRole('link', { name: 'Sign in' })).toHaveAttribute('href', signIn);
});

const price = (interval: 'week' | 'month' | 'year', amountMinor: number) => ({
	id: `price_${interval}`,
	lookupKey: `maal_${interval}ly_v1`,
	amountMinor,
	currency: 'eur',
	interval,
	intervalCount: 1
});
/** What the Worker says about the household's plan, before and during a trial. */
const planAnswer = (trialing: boolean) => ({
	schemaVersion: 1,
	capability: {
		householdId,
		state: trialing ? 'enabled' : 'disabled',
		stripeStatus: trialing ? 'trialing' : null,
		subscriberUserId: trialing ? 'user_alice' : null,
		stripePriceId: trialing ? 'price_month' : null,
		currentPeriodEnd: trialing ? '2099-01-27T12:00:00.000Z' : null,
		interruptionStartedAt: null,
		graceUntil: null,
		validUntil: trialing ? '2099-01-27T12:00:00.000Z' : null,
		cancelAtPeriodEnd: false,
		stale: false,
		source: 'stripe-d1'
	},
	prices: [price('week', 200), price('month', 500), price('year', 5000)],
	trialAvailable: !trialing,
	trialUnavailableReason: null,
	refreshedAt: '2026-08-22T12:00:00.000Z'
});

test('every old way to the plan leads to its page, and the sidebar has none', async ({ page }) => {
	await page.route('**/api/auth-slots/*/billing/status?*', (route) =>
		route.fulfill({ status: 503 })
	);
	await seed(page);
	for (const address of ['/subscribe', '/settings/billing', '/plan?settings=billing']) {
		await page.goto(address);
		await expect(page).toHaveURL(/\/subscribe$/);
		await expect(page.getByRole('heading', { name: 'Plan', exact: true })).toBeVisible();
		await expect(page.getByRole('dialog')).toHaveCount(0);
	}
	await expect(page.getByTestId('app-sidebar').getByRole('link')).toHaveText([
		'Meal Plan',
		'My Menu',
		'Household'
	]);
});

for (const { place, open, back } of [
	{
		place: 'Cloud sync',
		open: (page: Page) => page.goto('/household'),
		back: async (page: Page) => {
			await expect(page).toHaveURL(/\/household#sync$/);
			const sync = page.getByRole('region', { name: 'Cloud sync' });
			await expect(sync).toBeInViewport();
			await expect(sync).toBeFocused();
			await expect(sync.getByText('Trial until January 27, 2099')).toBeVisible();
		}
	},
	{
		place: 'Import recipe from a link',
		open: async (page: Page) => {
			await page.goto('/plan');
			await page.getByRole('button', { name: 'Add meal' }).first().click();
			await page.getByRole('combobox').fill('https://example.test/soup');
		},
		back: async (page: Page) => {
			await expect(page).toHaveURL(/\/plan$/);
			await page.getByRole('combobox').fill('https://example.test/soup');
			await expect(page.getByRole('option', { name: 'Import recipe from a link' })).toBeVisible();
		}
	},
	{
		place: 'Import',
		open: async (page: Page) => {
			await page.goto('/menu');
			await page.getByRole('button', { name: 'Add recipe' }).first().click();
		},
		back: async (page: Page) => {
			await expect(page).toHaveURL(/\/menu$/);
			await expect(page.getByRole('textbox', { name: 'Link' })).toBeEditable();
		}
	},
	{
		place: 'MCP keys',
		open: (page: Page) => page.goto('/settings/mcp'),
		back: async (page: Page) => {
			await expect(page).toHaveURL(/\/plan\?settings=mcp$/);
			await expect(page.getByRole('button', { name: 'Create MCP key' })).toBeEnabled();
		}
	}
]) {
	test(`a trial that starts from ${place} comes back there, now open`, async ({ page }) => {
		let trialing = false;
		await page.route('**/api/auth-slots/*/billing/status?*', (route) =>
			route.fulfill({ json: planAnswer(trialing) })
		);
		await page.route('**/api/auth-slots/*/billing/trial', (route) => {
			trialing = true;
			return route.fulfill({ json: { started: true } });
		});
		// Without a session the Worker refuses this read, and the plan then asks to sign in.
		await page.route('**/api/auth-slots/*/households/*', (route) => route.fulfill({ status: 503 }));
		await seed(page);

		await open(page);
		const lock = page.getByRole('group', { name: place, exact: true });
		await expect(lock.getByText('Requires a paid plan')).toBeVisible();
		await lock.getByRole('link', { name: 'See plans' }).click();
		await expect(page).toHaveURL(/\/subscribe\?from=/);
		await expect(page.getByRole('dialog')).toHaveCount(0);
		await page.getByRole('button', { name: 'Start trial' }).nth(1).click();

		await back(page);
		await expect(page.getByText('Requires a paid plan')).toHaveCount(0);
	});
}

/** A household without a plan, where paying at Stripe or starting a trial works. */
const withoutPlan = async (page: Page, { trialAvailable }: { trialAvailable: boolean }) => {
	const plan = { runs: false, stripeSendsBackTo: '' };
	await page.route('**/api/auth-slots/*/households/*', (route) => route.fulfill({ status: 503 }));
	await page.route('**/api/auth-slots/*/billing/status?*', (route) =>
		route.fulfill({
			json: { ...planAnswer(plan.runs), trialAvailable: trialAvailable && !plan.runs }
		})
	);
	await page.route('**/api/auth-slots/*/billing/trial', (route) => {
		plan.runs = true;
		return route.fulfill({ json: { started: true } });
	});
	// Stripe's page is another site, so the app closes there. Here it sends people back at once.
	await page.route('**/api/auth-slots/*/billing/checkout', (route) => {
		plan.runs = plan.stripeSendsBackTo.includes('checkout-success');
		return route.fulfill({ json: { url: plan.stripeSendsBackTo } });
	});
	await seed(page);
	return plan;
};
const seePlans = async (page: Page) => {
	await page.getByRole('link', { name: 'See plans' }).click();
	await expect(page.getByRole('heading', { name: 'Plan', exact: true })).toBeVisible();
};

for (const { way, trialAvailable, goBack } of [
	{
		way: 'starting a trial',
		trialAvailable: true,
		goBack: (page: Page) => page.getByRole('button', { name: 'Start trial' }).first().click()
	},
	{
		way: 'paying at Stripe',
		trialAvailable: false,
		goBack: async (page: Page, plan: Awaited<ReturnType<typeof withoutPlan>>) => {
			plan.stripeSendsBackTo = '/subscribe?from=recipe&billing=checkout-success';
			await page.getByRole('button', { name: 'Start subscription' }).first().click();
		}
	},
	{
		way: 'cancelling at Stripe',
		trialAvailable: false,
		goBack: async (page: Page, plan: Awaited<ReturnType<typeof withoutPlan>>) => {
			plan.stripeSendsBackTo = '/subscribe?from=recipe&cancelled';
			await page.getByRole('button', { name: 'Start subscription' }).first().click();
			await page.waitForURL(/cancelled/);
			await page.getByRole('link', { name: 'My Menu' }).click();
		}
	},
	{
		way: 'pressing Back',
		trialAvailable: true,
		goBack: async (page: Page) => {
			await page.goBack();
		}
	}
]) {
	test(`a half-written recipe is back after ${way}`, async ({ page }) => {
		const plan = await withoutPlan(page, { trialAvailable });
		await page.goto('/menu');
		await page.getByRole('button', { name: 'Add recipe' }).first().click();
		await page.getByLabel('Title', { exact: true }).fill('Leek pie');
		await page.getByRole('textbox', { name: 'Link' }).fill('https://example.test/leek-pie');
		await page.getByLabel('Description').fill('From grandma');
		await page.getByLabel('Ingredient 1 amount').fill('400');
		await page.getByRole('button', { name: 'Change picture' }).click();
		await page.getByRole('button', { name: 'Pasta', exact: true }).click();

		await seePlans(page);
		await goBack(page, plan);

		await expect(page).toHaveURL(/\/menu$/);
		await expect(page.getByLabel('Title', { exact: true })).toHaveValue('Leek pie');
		await expect(page.getByRole('textbox', { name: 'Link' })).toHaveValue(
			'https://example.test/leek-pie'
		);
		await expect(page.getByLabel('Description')).toHaveValue('From grandma');
		await expect(page.getByLabel('Ingredient 1 amount')).toHaveValue('400');
		await page.getByRole('button', { name: 'Change picture' }).click();
		await expect(page.getByRole('button', { name: 'Pasta', exact: true })).toHaveAttribute(
			'aria-pressed',
			'true'
		);

		// Thrown away now, so it doesn't come back a second time.
		await page.keyboard.press('Escape');
		await expect(page.getByRole('dialog')).toHaveCount(0);
		await page.getByRole('link', { name: 'Household', exact: true }).click();
		await page.getByRole('link', { name: 'My Menu' }).click();
		await expect(page.getByRole('heading', { name: 'My Menu' })).toBeVisible();
		await expect(page.getByRole('button', { name: 'Add recipe' }).first()).toBeVisible();
		await expect(page.getByRole('dialog')).toHaveCount(0);
	});
}

test('a photo that was still being prepared comes back too, and is stored once', async ({
	page
}) => {
	await withoutPlan(page, { trialAvailable: true });
	await page.goto('/menu');
	await page.getByRole('button', { name: 'Add recipe' }).first().click();
	await page.getByLabel('Title', { exact: true }).fill('Leek pie');
	await page.locator('input[type=file][accept="image/*"]').setInputFiles('static/icon-512.png');
	await seePlans(page);
	await page.goBack();
	await expect(page.getByLabel('Title', { exact: true })).toHaveValue('Leek pie');
	await page.getByRole('button', { name: 'Save recipe' }).click();

	const photo = page.getByRole('button', { name: 'Open Leek pie' }).locator('img');
	await expect
		.poll(() => photo.evaluate((image: HTMLImageElement) => image.naturalWidth))
		.toBeGreaterThan(0);
	const stored = await page.evaluate(async () => {
		const database = await new Promise<IDBDatabase>((resolve, reject) => {
			const request = indexedDB.open('maal-v2:production');
			request.onerror = () => reject(request.error);
			request.onsuccess = () => resolve(request.result);
		});
		const pictures = await new Promise<number>((resolve, reject) => {
			const request = database.transaction('pictures').objectStore('pictures').count();
			request.onerror = () => reject(request.error);
			request.onsuccess = () => resolve(request.result);
		});
		database.close();
		return pictures;
	});
	expect(stored).toBe(1);
});

test('a meal comes back from the plans with its day and link', async ({ page }) => {
	await withoutPlan(page, { trialAvailable: true });
	await page.goto('/plan');
	const day = page.getByRole('group', { name: /^Add meal on / }).nth(1);
	const date = (await day.getAttribute('aria-label'))!.slice('Add meal on '.length);
	await day.getByRole('button').click();
	await page.getByRole('combobox').fill('https://example.test/leek-pie');
	await seePlans(page);
	await page.getByRole('button', { name: 'Start trial' }).first().click();

	await expect(page.getByRole('combobox')).toHaveValue('https://example.test/leek-pie');
	await page.getByRole('combobox').fill('Leek pie');
	await page.getByRole('option', { name: 'New recipe: Leek pie' }).click();
	await page.getByRole('button', { name: 'Save recipe' }).click();
	await expect(page.getByLabel('Title', { exact: true })).toHaveCount(0);
	const dates = await page.evaluate(async () => {
		const database = await new Promise<IDBDatabase>((resolve, reject) => {
			const request = indexedDB.open('maal-v2:production');
			request.onerror = () => reject(request.error);
			request.onsuccess = () => resolve(request.result);
		});
		const meals = await new Promise<{ date: string | null }[]>((resolve, reject) => {
			const request = database.transaction('meals').objectStore('meals').getAll();
			request.onerror = () => reject(request.error);
			request.onsuccess = () => resolve(request.result);
		});
		database.close();
		return meals.map(({ date }) => date);
	});
	expect(dates).toEqual([date]);
});

test('keeps the approved settings and plan page composition at desktop and phone widths', async ({
	page
}) => {
	await page.route('**/api/auth-slots/*/billing/status?*', (route) =>
		route.fulfill({ json: planAnswer(false) })
	);
	// Without a session the Worker refuses this read, and the plan then asks to sign in.
	await page.route('**/api/auth-slots/*/households/*', (route) => route.fulfill({ status: 503 }));
	// The meal plan behind the settings shows the current week.
	await page.clock.setFixedTime(new Date('2026-08-24T12:00:00.000Z'));
	await page.setViewportSize({ width: 1280, height: 820 });
	await seed(page);
	await page.goto('/settings/account');
	await expect(page.getByRole('dialog').getByRole('heading', { name: 'Settings' })).toBeVisible();
	await expect(page).toHaveScreenshot('settings-account-desktop.png', {
		animations: 'disabled',
		maxDiffPixelRatio: 0.01
	});

	await page.goto('/subscribe');
	await expect(page.getByRole('button', { name: 'Start trial' })).toHaveCount(3);
	await expect(page.getByTestId('shared-app-shell')).toHaveCount(1);
	await expect(page).toHaveScreenshot('plan-page-desktop.png', {
		animations: 'disabled',
		maxDiffPixelRatio: 0.01
	});

	await page.setViewportSize({ width: 390, height: 844 });
	await page.goto('/settings/security');
	await expect(page.getByRole('heading', { name: 'Sign-in' })).toBeVisible();
	await expect(page).toHaveScreenshot('settings-security-phone.png', {
		animations: 'disabled',
		maxDiffPixelRatio: 0.01
	});
});
