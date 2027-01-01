import Dexie from 'dexie';
import { afterEach, expect, test, vi } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';

import type { AuthSlotId } from '$lib/auth-slots/index.js';
import { projectAuthCallback } from '$lib/client/auth-slot-projection.js';
import { openMaalDatabase, type MaalDatabase } from '$lib/client/local/database.js';
import LocalSettingsDialog from '$lib/components/local-settings-dialog.svelte';
import '../../src/routes/layout.css';

vi.mock('$app/state', () => ({
	page: { url: new URL('https://maal.test/plan?settings=account'), state: {} }
}));

const timestamp = '2026-08-21T12:00:00.000Z';
const authSlotId = 'a'.repeat(32) as AuthSlotId;
const withdrawal = `/api/auth-slots/${authSlotId}/billing/withdrawal`;
let database: MaalDatabase | undefined;

afterEach(async () => {
	vi.unstubAllGlobals();
	database?.close();
	if (database) await Dexie.delete(database.name);
});

/** Alice signs in on a device that knows nothing yet, and opens her account settings. */
const openOnNewDevice = async (answer: { paysForPlan?: true }) => {
	database = await openMaalDatabase(`withdraw-in-settings-${crypto.randomUUID()}`);
	await projectAuthCallback(
		database,
		{ authSlotId, authStatus: 'authenticated' },
		{
			fetcher: async () =>
				Response.json({
					schemaVersion: 1,
					authSlotId,
					status: 'authenticated',
					workosUserId: 'user_alice',
					email: 'alice@example.test',
					firstName: 'Alice',
					lastName: 'de Vries',
					profilePictureUrl: null,
					verifiedAt: timestamp,
					// She left the household.
					households: [],
					...answer
				})
		}
	);
	const asked: string[] = [];
	vi.stubGlobal('fetch', async (input: string, init?: RequestInit) => {
		const request = `${init?.method ?? 'GET'} ${input}`;
		// Everyone with an account has an invite link, also without a plan.
		if (input.endsWith('/referrals')) return Response.json({ code: 'A', joined: [], waiting: 0 });
		asked.push(init?.body ? `${request} ${String(init.body)}` : request);
		return Response.json(
			init?.method === 'POST'
				? { submittedAt: timestamp, refund: { amountMinor: 300, currency: 'eur' } }
				: {
						plans: [
							{
								householdId: 'org_canal',
								householdName: 'Canal kitchen',
								stripeStatus: 'active',
								withdrawalUntil: '2098-12-31T12:00:00.000Z'
							}
						]
					}
		);
	});
	render(LocalSettingsDialog, { database });
	await expect.element(page.getByRole('button', { name: 'Delete account' })).toBeVisible();
	return asked;
};

test('someone who never paid opens the settings without a billing request', async () => {
	const asked = await openOnNewDevice({});

	await new Promise((resolve) => setTimeout(resolve, 200));
	expect(asked).toEqual([]);
});

test('someone who paid and left withdraws in the settings of a new device', async () => {
	const asked = await openOnNewDevice({ paysForPlan: true });

	await expect.element(page.getByText('Canal kitchen')).toBeVisible();
	await page.getByRole('button', { name: 'Withdraw from contract' }).click();
	await page.getByRole('button', { name: 'Confirm withdrawal' }).click();

	await expect.element(page.getByText(/€3 is on its way back to you/)).toBeVisible();
	expect(asked).toEqual([`GET ${withdrawal}`, `POST ${withdrawal} {"householdId":"org_canal"}`]);
});
