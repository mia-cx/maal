import Dexie from 'dexie';
import { uuidv7 } from 'uuidv7';
import { afterEach, expect, test, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';

import { openMaalDatabase, type MaalDatabase } from '$lib/client/local/database.js';
import AccountDeletionNotice from '$lib/components/account-deletion-notice.svelte';
import AccountDeletionSection from '$lib/components/settings/account-deletion-section.svelte';
import PlansOutOfReach from '$lib/components/settings/plans-out-of-reach.svelte';
import '../../src/routes/layout.css';

const timestamp = '2026-08-21T12:00:00.000Z' as const;
const recoverableUntil = '2099-01-31T12:00:00.000Z' as const;
const authSlotId = 'a'.repeat(32);
const route = `/api/auth-slots/${authSlotId}/account-deletion`;
const databases: MaalDatabase[] = [];

afterEach(async () => {
	vi.restoreAllMocks();
	for (const database of databases) database.close();
	await Promise.all(databases.map((database) => Dexie.delete(database.name)));
	databases.length = 0;
});

const seed = async () => {
	const database = await openMaalDatabase(`account-deletion-${crypto.randomUUID()}`);
	databases.push(database);
	const profile = {
		profileId: uuidv7(),
		workosUserId: 'user_alice',
		displayName: 'Alice de Vries',
		email: 'alice@example.test',
		profilePictureUrl: null,
		locale: 'en-NL',
		timezone: null,
		pinSalt: null,
		pinVerifier: null,
		lockPolicy: 'none',
		lastUsedAt: timestamp,
		authState: 'authenticated'
	} as const;
	const slot = {
		authSlotId,
		profileId: profile.profileId,
		workosUserId: 'user_alice',
		sessionState: 'authenticated',
		lastRefreshedAt: timestamp,
		lastVerifiedAt: timestamp,
		nextRetryAt: null,
		retryCount: 0
	} as const;
	await database.profiles.add(profile);
	await database.authSlots.add(slot);
	await database.uiState.put({ key: 'activeProfileId', value: profile.profileId });
	return { database, profile, slot };
};

/** Answers each `METHOD path` with a JSON body, and fails every other request. */
const answer = (responses: Record<string, { status?: number; body: unknown }>) =>
	vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
		const response = responses[`${init?.method ?? 'GET'} ${String(input)}`];
		return response
			? Response.json(response.body, { status: response.status ?? 200 })
			: new Response(null, { status: 500 });
	});

test('deleting an account explains why sync stopped, and restoring it signs the device back in', async () => {
	const { database, profile, slot } = await seed();
	answer({
		[`POST ${route}`]: { body: { recoverableUntil } },
		[`PATCH ${route}`]: { body: { restored: true } },
		[`GET /api/auth-slots/${authSlotId}/`]: {
			body: {
				schemaVersion: 1,
				authSlotId,
				status: 'authenticated',
				workosUserId: 'user_alice',
				email: 'alice@example.test',
				firstName: 'Alice',
				lastName: 'de Vries',
				profilePictureUrl: null,
				verifiedAt: timestamp,
				households: []
			}
		}
	});
	render(AccountDeletionNotice, { database });
	render(AccountDeletionSection, { database, profile, slot, signInHref: null });

	await page.getByRole('button', { name: 'Delete account' }).click();
	const dialog = page.getByRole('dialog');
	await expect.element(dialog.getByRole('button', { name: 'Export data first' })).toBeVisible();
	await dialog.getByRole('button', { name: 'Delete account' }).click();

	const notice = page.getByTestId('account-deletion-notice');
	await expect.element(notice).toHaveTextContent('Sync is off');
	await expect.element(notice).toHaveTextContent('January 31, 2099');
	await expect(database.authSlots.get(authSlotId)).resolves.toMatchObject({
		sessionState: 'reauthRequired'
	});

	await notice.getByRole('button', { name: 'Restore account' }).click();

	await expect.element(notice).not.toBeInTheDocument();
	const restored = await database.authSlots.get(authSlotId);
	expect(restored).toMatchObject({ sessionState: 'authenticated' });
	expect(restored).not.toHaveProperty('accountRecoverableUntil');
});

test('holding Enter on Delete account only opens the question, on Cancel', async () => {
	const { database, profile, slot } = await seed();
	const fetch = answer({ [`POST ${route}`]: { body: { recoverableUntil } } });
	render(AccountDeletionSection, { database, profile, slot, signInHref: null });
	const trigger = page.getByRole('button', { name: 'Delete account' });
	await expect.element(trigger).toBeVisible();
	(trigger.element() as HTMLElement).focus();

	// The key repeats 40 times before it is let go.
	await userEvent.keyboard('{Enter>40/}');

	const dialog = page.getByRole('dialog');
	await expect.element(dialog.getByRole('button', { name: 'Cancel' })).toHaveFocus();
	expect(fetch).not.toHaveBeenCalled();
});

test('someone who pays for a household learns what to settle first', async () => {
	const { database, profile, slot } = await seed();
	answer({
		[`POST ${route}`]: {
			status: 409,
			body: {
				error: {
					_tag: 'AccountDeletionBlocked',
					reason: 'billing_owner_required',
					households: ['Canal kitchen']
				}
			}
		}
	});
	render(AccountDeletionSection, { database, profile, slot, signInHref: null });

	await page.getByRole('button', { name: 'Delete account' }).click();
	const dialog = page.getByRole('dialog');
	await dialog.getByRole('button', { name: 'Delete account' }).click();

	await expect
		.element(dialog.getByRole('alert'))
		.toHaveTextContent('You pay for Canal kitchen. Cancel the plan or transfer billing first.');
});

test('someone whose plan page is out of reach withdraws in the account settings', async () => {
	const { database, profile } = await seed();
	const withdrawal = `/api/auth-slots/${authSlotId}/billing/withdrawal`;
	const requests = answer({
		[`GET ${withdrawal}`]: {
			body: {
				plans: [
					{
						householdId: 'org_canal',
						householdName: 'Canal kitchen',
						stripeStatus: 'active',
						withdrawalUntil: '2098-12-31T12:00:00.000Z'
					}
				]
			}
		},
		[`POST ${withdrawal}`]: {
			body: { submittedAt: timestamp, refund: { amountMinor: 300, currency: 'eur' } }
		}
	});
	render(PlansOutOfReach, { database, profile });

	await expect.element(page.getByText('Canal kitchen')).toBeVisible();
	await page.getByRole('button', { name: 'Withdraw from contract' }).click();
	await page.getByRole('dialog').getByRole('button', { name: 'Confirm withdrawal' }).click();

	await expect.element(page.getByText(/€3 is on its way back to you/)).toBeVisible();
	expect(requests.mock.calls.at(-1)?.[1]?.body).toBe('{"householdId":"org_canal"}');
});
