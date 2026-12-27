import { afterFirstScreen } from '$lib/first-screen.js';

// Part of the first download, although it starts later: without a connection by then, sync would
// stay off until a reload.
import { startBackgroundWork } from './background.js';
import { refreshBillingOnLoad } from './billing.js';
import {
	clearBrowserDatabasePromises,
	getBrowserDatabase,
	isBrowserRecoveryRequired,
	markBrowserRecoveryRequired
} from './local/browser.js';
import { readRecoveryState } from './local/recovery.js';
import { followProfileLanguage } from './profile-language.js';

/**
 * Opens this device's data, or sends a damaged device to recovery. The background work starts once
 * the first screen is there. A `personal` page also shows the active profile's language.
 */
export const startPlanner = async ({ personal }: { personal: boolean }): Promise<void> => {
	if (isBrowserRecoveryRequired()) {
		window.location.replace('/recovery');
		return;
	}

	try {
		const database = await getBrowserDatabase();
		const recovery = await readRecoveryState(database);
		if (recovery.state === 'required') {
			database.close();
			throw new TypeError('Local recovery is required.');
		}
		if (personal) await followProfileLanguage(database);
		// Read now, because the app may change the address before the rest starts.
		const url = new URL(window.location.href);
		// Someone who comes back from Stripe paid for the household that is open now, and may switch.
		const paid = url.searchParams.has('billing');
		if (paid) void refreshBillingOnLoad(database, url);
		void afterFirstScreen().then(() => {
			if (!paid) void refreshBillingOnLoad(database, url);
			startBackgroundWork(database);
		});
	} catch {
		clearBrowserDatabasePromises();
		markBrowserRecoveryRequired();
		window.location.replace('/recovery');
	}
};
