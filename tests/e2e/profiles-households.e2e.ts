import { expect, test, type Locator, type Page } from '@playwright/test';

import { holdSlotReads, isSlotRead } from './slot-reads';

const resetDatabase = async () => {
	const databaseName = 'maal-v2:production';
	await new Promise<void>((resolve, reject) => {
		const request = indexedDB.deleteDatabase(databaseName);
		request.onerror = () => reject(request.error);
		request.onsuccess = () => resolve();
	});
};

const seedCurrentDatabase = async () => {
	const databaseName = 'maal-v2:production';
	const database = await new Promise<IDBDatabase>((resolve, reject) => {
		const request = indexedDB.open(databaseName);
		request.onerror = () => reject(request.error);
		request.onsuccess = () => resolve(request.result);
	});
	const requiredStores = ['profiles', 'authSlots', 'households', 'memberships', 'uiState'];
	const missingStores = requiredStores.filter(
		(store) => !database.objectStoreNames.contains(store)
	);
	if (missingStores.length > 0) {
		throw new Error(
			`Missing stores ${missingStores.join(', ')}; available: ${Array.from(database.objectStoreNames).join(', ')}`
		);
	}
	const transaction = database.transaction(requiredStores, 'readwrite');
	const timestamp = '2026-08-21T12:00:00.000Z';
	const aliceProfileId = '01990c69-7f00-7000-8000-000000000001';
	const bobProfileId = '01990c69-7f00-7000-8000-000000000002';
	transaction.objectStore('profiles').put({
		profileId: aliceProfileId,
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
	transaction.objectStore('profiles').put({
		profileId: bobProfileId,
		workosUserId: 'user_bob',
		displayName: 'Bob de Vries',
		email: 'bob@example.test',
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
		profileId: aliceProfileId,
		workosUserId: 'user_alice',
		sessionState: 'authenticated',
		lastRefreshedAt: timestamp,
		lastVerifiedAt: timestamp,
		nextRetryAt: null,
		retryCount: 0
	});
	transaction.objectStore('authSlots').put({
		authSlotId: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
		profileId: bobProfileId,
		workosUserId: 'user_bob',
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
		householdId: 'org_canal_kitchen',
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
	const permissions = [
		'households:write',
		'recipes:read',
		'recipes:write',
		'meals:read',
		'meals:write'
	];
	for (const [membershipId, workosUserId, roleSlug] of [
		['membership_alice', 'user_alice', 'admin'],
		['membership_bob', 'user_bob', 'member']
	]) {
		transaction.objectStore('memberships').put({
			membershipId,
			householdId: 'org_canal_kitchen',
			workosUserId,
			roleSlug,
			permissions,
			status: 'active',
			directoryManaged: false,
			workosCreatedAt: timestamp,
			lastVerifiedAt: timestamp,
			updatedAt: timestamp,
			detachedAt: null,
			denialCode: null,
			source: 'workos'
		});
	}
	transaction.objectStore('uiState').put({ key: 'activeProfileId', value: aliceProfileId });
	transaction.objectStore('uiState').put({
		key: `activeHouseholdId:${aliceProfileId}`,
		value: 'org_canal_kitchen'
	});
	transaction.objectStore('uiState').put({
		key: `activeHouseholdId:${bobProfileId}`,
		value: 'org_canal_kitchen'
	});
	await new Promise<void>((resolve, reject) => {
		transaction.oncomplete = () => resolve();
		transaction.onerror = () => reject(transaction.error);
	});
	database.close();
};

const seedProfilesAndHousehold = async (page: Page) => {
	// Seeded slots have no server session; a refresh must not invalidate fixture authentication.
	await holdSlotReads(page);
	await page.route('**/api/auth-slots/*/households/org_canal_kitchen', (route) =>
		route.fulfill({ status: 503 })
	);
	await page.goto('/');
	await page.evaluate(resetDatabase);
	await page.goto('/household');
	await expect
		.poll(() =>
			page.evaluate(async () => {
				const database = await new Promise<IDBDatabase>((resolve, reject) => {
					const request = indexedDB.open('maal-v2:production');
					request.onerror = () => reject(request.error);
					request.onsuccess = () => resolve(request.result);
				});
				const ready =
					database.version === 20 &&
					['profiles', 'authSlots', 'households', 'memberships', 'uiState'].every((store) =>
						database.objectStoreNames.contains(store)
					);
				database.close();
				return ready;
			})
		)
		.toBe(true);
	await page.evaluate(seedCurrentDatabase);
	await page.reload();
};

// Opening household settings refreshes the member and invite projection: an explicit household
// administration request, which spec §2 permits for free users. Everything else stays local.
const isHouseholdRefresh = (url: string): boolean =>
	/^\/api\/auth-slots\/[a-z0-9]{32}\/households\/org_canal_kitchen$/.test(new URL(url).pathname);

test('switches real local profiles with a PIN and changes household data without remote content requests', async ({
	page
}) => {
	const remoteRequests: string[] = [];
	page.on('request', (request) => {
		if (
			new URL(request.url()).pathname.startsWith('/api/') &&
			!isHouseholdRefresh(request.url()) &&
			!isSlotRead(request)
		) {
			remoteRequests.push(request.url());
		}
	});
	await seedProfilesAndHousehold(page);

	await expect(page.getByRole('heading', { name: 'Household settings' })).toBeVisible();
	await expect(page.getByLabel('Name', { exact: true })).toHaveValue('Canal kitchen');

	await page.getByRole('button', { name: /AD Alice de Vries alice@example\.test/ }).click();
	await page.getByRole('menuitem', { name: /Set profile PIN/ }).click();
	await page.getByPlaceholder('4 to 8 numbers').fill('4826');
	await page.getByRole('button', { name: 'Save PIN' }).click();

	await page.getByRole('button', { name: /AD Alice de Vries alice@example\.test/ }).click();
	await page.getByRole('menuitem', { name: /Bob de Vries/ }).click();
	await expect(
		page.getByRole('button', { name: /BD Bob de Vries bob@example\.test/ })
	).toBeVisible();
	await page.getByRole('button', { name: /BD Bob de Vries bob@example\.test/ }).click();
	await page.getByRole('menuitem', { name: /Alice de Vries/ }).click();
	await expect(page.getByRole('heading', { name: 'Open Alice de Vries' })).toBeVisible();
	await page.getByLabel('Profile PIN').fill('4826');
	await page.getByRole('button', { name: 'Open profile' }).click();
	await expect(
		page.getByRole('button', { name: /AD Alice de Vries alice@example\.test/ })
	).toBeVisible();

	const name = page.getByLabel('Name', { exact: true });
	await name.fill('Friday table');
	await page.getByRole('button', { name: 'Save household' }).click();
	await expect(name).toHaveValue('Friday table');
	await expect(page.getByText('Household settings saved.')).toBeVisible();
	expect(remoteRequests).toEqual([]);
});

test('a locked profile hides its data until its PIN or a fresh sign-in opens it', async ({
	page
}) => {
	await seedProfilesAndHousehold(page);
	const alice = page.getByRole('button', { name: /AD Alice de Vries alice@example\.test/ });
	const lockScreen = page.getByRole('heading', { name: 'Open Alice de Vries' });
	const setPin = async (pin: string) => {
		await page.getByPlaceholder('4 to 8 numbers').fill(pin);
		await page.getByRole('button', { name: 'Save PIN' }).click();
	};
	const lock = async () => {
		await alice.click();
		await page.getByRole('menuitem', { name: 'Lock profile' }).click();
		await expect(lockScreen).toBeVisible();
	};

	await alice.click();
	await page.getByRole('menuitem', { name: /Set profile PIN/ }).click();
	await setPin('4826');
	await lock();
	await expect(page.getByTestId('shared-app-shell')).toHaveCount(0);
	await page.reload();
	await expect(lockScreen).toBeVisible();
	await expect(page.getByText('Canal kitchen')).toHaveCount(0);

	await page.getByLabel('Profile PIN').fill('1111');
	await page.getByRole('button', { name: 'Open profile' }).click();
	await expect(page.getByText('That PIN did not match.')).toBeVisible();
	await page.getByLabel('Profile PIN').fill('4826');
	await page.getByRole('button', { name: 'Open profile' }).click();
	await expect(page.getByLabel('Name', { exact: true })).toHaveValue('Canal kitchen');

	await alice.click();
	await page.getByRole('menuitem', { name: /Change profile PIN/ }).click();
	await setPin('1234');
	await expect(page.getByText('Enter the current PIN.')).toBeVisible();
	await page.getByLabel('Current PIN').fill('4826');
	await setPin('1234');
	await expect(page.getByRole('dialog')).toHaveCount(0);

	await lock();
	await page.route('**/api/auth-slots/*/authorize?**', (route) =>
		route.fulfill({ status: 200, contentType: 'text/plain', body: 'WorkOS sign-in' })
	);
	await page.getByRole('button', { name: 'Forgot PIN?' }).click();
	await expect(page).toHaveURL(
		/\/api\/auth-slots\/a{32}\/authorize\?purpose=reauthenticate&returnTo=%2Fplan&pinResetNonce=[0-9a-f]{32}$/
	);
});

test('removes the only local profile from the lock screen only after confirmation', async ({
	page
}) => {
	await seedProfilesAndHousehold(page);
	await page.evaluate(async () => {
		const database = await new Promise<IDBDatabase>((resolve, reject) => {
			const request = indexedDB.open('maal-v2:production');
			request.onerror = () => reject(request.error);
			request.onsuccess = () => resolve(request.result);
		});
		const transaction = database.transaction(['profiles', 'authSlots'], 'readwrite');
		transaction.objectStore('profiles').delete('01990c69-7f00-7000-8000-000000000002');
		transaction.objectStore('authSlots').delete('bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb');
		await new Promise<void>((resolve, reject) => {
			transaction.oncomplete = () => resolve();
			transaction.onerror = () => reject(transaction.error);
		});
		database.close();
	});
	await page.reload();

	const alice = page.getByRole('button', { name: /AD Alice de Vries alice@example\.test/ });
	await alice.click();
	await page.getByRole('menuitem', { name: /Set profile PIN/ }).click();
	await page.getByPlaceholder('4 to 8 numbers').fill('4826');
	await page.getByRole('button', { name: 'Save PIN' }).click();
	await alice.click();
	await page.getByRole('menuitem', { name: 'Lock profile' }).click();
	await expect(page.getByRole('heading', { name: 'Open Alice de Vries' })).toBeVisible();
	await page.reload();
	await expect(page.getByRole('heading', { name: 'Open Alice de Vries' })).toBeVisible();
	await expect(page.getByTestId('shared-app-shell')).toHaveCount(0);
	await expect(page.getByText('Other profiles', { exact: true })).toHaveCount(0);

	let removalRequests = 0;
	await page.route('**/api/auth-slots/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/', async (route) => {
		removalRequests += 1;
		expect(route.request().method()).toBe('DELETE');
		await route.fulfill({ status: removalRequests === 1 ? 503 : 204 });
	});
	const remove = page.getByRole('button', { name: 'Remove from this device', exact: true });
	const dialog = page.getByRole('dialog', {
		name: 'Remove Alice de Vries from this device?'
	});
	await remove.click();
	await expect(dialog).toBeVisible();
	await expect(dialog.getByRole('button', { name: 'Export data first' })).toHaveCount(0);
	expect(removalRequests).toBe(0);
	await page.keyboard.press('Escape');
	await expect(dialog).toHaveCount(0);
	await expect(page.getByRole('heading', { name: 'Open Alice de Vries' })).toBeVisible();
	expect(removalRequests).toBe(0);

	await remove.click();
	await dialog.getByRole('button', { name: 'Remove profile' }).click();
	await expect(dialog.getByRole('alert')).toHaveText(
		'This profile could not be removed. Check the connection and try again.'
	);
	await page.keyboard.press('Escape');
	await expect(dialog).toHaveCount(0);
	await expect(page.getByRole('heading', { name: 'Open Alice de Vries' })).toBeVisible();
	await remove.click();
	await dialog.getByRole('button', { name: 'Remove profile' }).click();
	await expect(dialog).toHaveCount(0);
	await expect(
		page.getByRole('heading', { name: 'Sign in to set up your household' })
	).toBeVisible();
	expect(removalRequests).toBe(2);
	await page.reload();
	await expect(
		page.getByRole('heading', { name: 'Sign in to set up your household' })
	).toBeVisible();
});

test('keeps the approved household layout usable at kitchen-tablet and phone widths', async ({
	page
}) => {
	await page.setViewportSize({ width: 1024, height: 768 });
	await seedProfilesAndHousehold(page);
	await expect(page.getByRole('heading', { name: 'Household settings' })).toBeVisible();
	await expect(page.getByRole('heading', { name: 'Members' })).toBeVisible();

	await page.setViewportSize({ width: 390, height: 844 });
	await expect(page.getByRole('heading', { name: 'Canal kitchen' })).toBeVisible();
	await expect(page.getByRole('button', { name: 'Save household' })).toBeVisible();
});

test('signing out while offline says so in the menu that is still open', async ({ page }) => {
	await seedProfilesAndHousehold(page);
	await page.route('**/api/auth-slots/*/', (route) => route.abort());
	await page.getByRole('button', { name: 'Alice de Vries' }).click();
	await page.getByRole('menuitem', { name: 'Sign out', exact: true }).click();

	await expect(page.getByRole('menuitem', { name: /^Sign out/ }).getByRole('alert')).toContainText(
		'needs a connection'
	);
});

test('on a phone the drawer closes when someone goes to a page, and on Escape', async ({
	page
}) => {
	await seedProfilesAndHousehold(page);
	await page.setViewportSize({ width: 390, height: 844 });
	const open = page.getByRole('button', { name: 'Toggle Sidebar' });
	const drawer = page.getByRole('dialog', { name: 'Sidebar' });

	await open.press('Enter');
	await expect(drawer).toBeVisible();
	await page.keyboard.press('Escape');
	await expect(drawer).toHaveCount(0);
	await expect(open).toBeFocused();

	await open.press('Enter');
	await drawer.getByRole('link', { name: 'My Menu' }).press('Enter');
	await expect(page).toHaveURL(/\/menu$/);
	await expect(drawer).toHaveCount(0);
	await expect(page.getByRole('main')).toBeFocused();
});

/** A schedule that just opened first puts itself on the right day, once it knows its width. */
const atRest = async (schedule: Locator) => {
	const position = () => schedule.evaluate(({ scrollLeft, scrollTop }) => [scrollLeft, scrollTop]);
	await expect(async () => {
		const before = await position();
		await schedule.page().waitForTimeout(500);
		expect(await position()).toEqual(before);
	}).toPass();
};

test('Tab brings each day of the week into view in a narrow window', async ({ page }) => {
	await seedProfilesAndHousehold(page);
	await page.setViewportSize({ width: 390, height: 844 });
	await page.goto('/plan');
	const week = page.getByRole('region', { name: 'Multi-day schedule' });
	await atRest(week);
	await week.getByRole('button', { name: 'Plan a meal' }).first().focus();

	for (let step = 0; step < 12; step += 1) {
		await page.keyboard.press('Tab');
		// Longer than the week takes to settle on a day.
		await page.waitForTimeout(400);
		await expect(week.locator(':focus'), `after step ${step}`).toBeInViewport();
	}
});

test('Tab keeps the next week of the month in view', async ({ page }) => {
	await seedProfilesAndHousehold(page);
	await page.setViewportSize({ width: 390, height: 844 });
	await page.goto('/plan');
	await page.getByText('Month', { exact: true }).click();
	const month = page.getByRole('region', { name: 'Monthly schedule' });
	await atRest(month);

	// The last day in view has the focus, and the month is just snapping back to a whole week.
	await month.evaluate(async (region) => {
		const bottom = region.getBoundingClientRect().bottom;
		[...region.querySelectorAll<HTMLElement>('button[aria-label$="in day view"]')]
			.findLast((day) => day.getBoundingClientRect().bottom < bottom)
			?.focus({ preventScroll: true });
		region.scrollTop += 40;
		const nudged = region.scrollTop;
		while (region.scrollTop === nudged) await new Promise(requestAnimationFrame);
	});
	await page.keyboard.press('Tab');
	await page.waitForTimeout(800);

	await expect(month.locator(':focus')).toBeInViewport();
});

test('leaves through the auth-slot client path while preserving both local profiles and the snapshot', async ({
	page
}) => {
	await seedProfilesAndHousehold(page);
	await page.evaluate(async () => {
		const database = await new Promise<IDBDatabase>((resolve, reject) => {
			const request = indexedDB.open('maal-v2:production');
			request.onerror = () => reject(request.error);
			request.onsuccess = () => resolve(request.result);
		});
		const transaction = database.transaction('memberships', 'readwrite');
		const store = transaction.objectStore('memberships');
		const bob = await new Promise<Record<string, unknown>>((resolve, reject) => {
			const request = store.get('membership_bob');
			request.onerror = () => reject(request.error);
			request.onsuccess = () => resolve(request.result as Record<string, unknown>);
		});
		store.put({ ...bob, roleSlug: 'admin' });
		await new Promise<void>((resolve, reject) => {
			transaction.oncomplete = () => resolve();
			transaction.onerror = () => reject(transaction.error);
		});
		database.close();
	});
	await page.reload();

	const leavePath =
		'/api/auth-slots/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/households/org_canal_kitchen/membership';
	let leaveRequests = 0;
	await page.route(`**${leavePath}`, async (route) => {
		leaveRequests += 1;
		expect(route.request().method()).toBe('DELETE');
		await route.fulfill({
			status: 200,
			contentType: 'application/json',
			body: JSON.stringify({
				schemaVersion: 1,
				payload: {
					householdId: 'org_canal_kitchen',
					membershipId: 'membership_alice',
					removed: true
				}
			})
		});
	});

	await page.getByRole('button', { name: 'Leave household' }).click();
	const dialog = page.getByRole('dialog', { name: 'Leave household?' });
	await expect(dialog).toBeVisible();
	await dialog.getByRole('button', { name: 'Leave household' }).click();
	await expect(page.getByRole('heading', { name: 'Copy on this device' })).toBeVisible();
	expect(leaveRequests).toBe(1);

	await page.getByRole('button', { name: 'Export snapshot' }).click();
	const exportDialog = page.getByRole('dialog', { name: 'Import or export data' });
	await expect(exportDialog.getByRole('button', { name: 'Export Maal archive' })).toBeEnabled();
	await page.keyboard.press('Escape');

	await page.getByRole('button', { name: /AD Alice de Vries alice@example\.test/ }).click();
	await page.getByRole('menuitem', { name: /Bob de Vries/ }).click();
	await expect(
		page.getByRole('button', { name: /BD Bob de Vries bob@example\.test/ })
	).toBeVisible();
	await expect(page.getByRole('heading', { name: 'Household settings' })).toBeVisible();
});

test('opens create-or-join onboarding from New household while a household exists', async ({
	page
}) => {
	await seedProfilesAndHousehold(page);
	await page.getByRole('button', { name: /Canal kitchen/ }).click();
	await page.getByRole('menuitem', { name: 'New household' }).click();

	await expect(page.getByRole('heading', { name: 'Set up your household' })).toBeVisible();
	await expect(page.getByRole('button', { name: 'Join household' })).toBeVisible();
});

test('opens a shared invite link as join with the code filled in', async ({ page }) => {
	await seedProfilesAndHousehold(page);
	await page.goto('/invite/7kq2-mz4h-xp9a');

	await expect(page).toHaveURL('/household?join=7KQ2MZ4HXP9A');
	await expect(page.getByLabel('Invite code')).toHaveValue('7KQ2MZ4HXP9A');
});

for (const authentication of ['signedOut', 'revokedSlot', 'profileReauth', 'slotReauth'] as const) {
	test(`authenticates ${authentication} before joining an invite while keeping local settings usable`, async ({
		page
	}) => {
		await seedProfilesAndHousehold(page);
		if (authentication === 'signedOut') {
			await page.route('**/api/auth-slots/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/', (route) => {
				if (isSlotRead(route.request())) return route.fallback();
				expect(route.request().method()).toBe('DELETE');
				return route.fulfill({ status: 204 });
			});
			await page.getByRole('button', { name: /AD Alice de Vries alice@example\.test/ }).click();
			await page.getByRole('menuitem', { name: 'Sign out', exact: true }).click();
			await page.getByRole('button', { name: /AD Alice de Vries alice@example\.test/ }).click();
			await expect(page.getByRole('menuitem', { name: 'Sign out', exact: true })).toHaveCount(0);
			await page.keyboard.press('Escape');
		} else {
			await page.evaluate(async (authentication) => {
				const database = await new Promise<IDBDatabase>((resolve, reject) => {
					const request = indexedDB.open('maal-v2:production');
					request.onerror = () => reject(request.error);
					request.onsuccess = () => resolve(request.result);
				});
				const storeName = authentication === 'profileReauth' ? 'profiles' : 'authSlots';
				const transaction = database.transaction(storeName, 'readwrite');
				const store = transaction.objectStore(storeName);
				const request = store.get(
					authentication === 'profileReauth'
						? '01990c69-7f00-7000-8000-000000000001'
						: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
				);
				request.onsuccess = () => {
					store.put({
						...request.result,
						...(authentication === 'profileReauth'
							? { authState: 'reauthRequired' }
							: { sessionState: authentication === 'revokedSlot' ? 'revoked' : 'reauthRequired' })
					});
				};
				await new Promise<void>((resolve, reject) => {
					transaction.oncomplete = () => resolve();
					transaction.onerror = () => reject(transaction.error);
				});
				database.close();
			}, authentication);
			await page.reload();
		}

		await expect(page.getByRole('heading', { name: 'Household settings' })).toBeVisible();
		await page.getByLabel('Name', { exact: true }).fill('Local kitchen');
		await page.getByRole('button', { name: 'Save household' }).click();
		await expect(page.getByText('Household settings saved.')).toBeVisible();
		await page.goto('/invite/7kq2-mz4h-xp9a');
		await expect(
			page.getByRole('heading', { name: 'Sign in to join this household' })
		).toBeVisible();
		await expect(page.getByRole('button', { name: 'Join household' })).toHaveCount(0);

		const signIn = page.getByRole('link', { name: 'Sign in', exact: true });
		const href = await signIn.getAttribute('href');
		expect(href).not.toBeNull();
		const authorization = new URL(href!, page.url());
		expect(authorization.searchParams.get('returnTo')).toBe('/household?join=7KQ2MZ4HXP9A');
		if (authentication === 'signedOut' || authentication === 'revokedSlot') {
			expect(authorization.searchParams.get('purpose')).toBe('add-profile');
			expect(authorization.pathname).toMatch(/^\/api\/auth-slots\/[a-z0-9]{32}\/authorize$/);
			expect(authorization.pathname).not.toContain('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa');
		} else {
			expect(authorization.searchParams.get('purpose')).toBe('reauthenticate');
			expect(authorization.pathname).toBe(
				'/api/auth-slots/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/authorize'
			);
		}
		await page.route('**/api/auth-slots/*/authorize?**', (route) =>
			route.fulfill({ status: 200, contentType: 'text/plain', body: 'WorkOS sign-in' })
		);
		await signIn.click();
		await expect(page).toHaveURL(authorization.href);
	});
}
