import { afterFirstScreen } from '$lib/first-screen.js';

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
		// Read now, because the app may change the address before the background work starts.
		const url = new URL(window.location.href);
		void afterFirstScreen()
			.then(() => import('./background.js'))
			.then(({ startBackgroundWork }) => startBackgroundWork(database, url));
	} catch {
		clearBrowserDatabasePromises();
		markBrowserRecoveryRequired();
		window.location.replace('/recovery');
	}
};
