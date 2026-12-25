import { localizeHref } from '$lib/paraglide/runtime';

import { refreshBillingOnLoad } from './billing.js';
import {
	clearBrowserDatabasePromises,
	getBrowserDatabase,
	isBrowserRecoveryRequired,
	markBrowserRecoveryRequired
} from './local/browser.js';
import { readRecoveryState } from './local/recovery.js';
import { startPictureSync } from './pictures/sync.js';
import { linkRecipeFoods } from './recipes/food-links.js';
import { startForegroundRecipeRetention } from './recipes/retention.js';
import { attachWaitingPhotos } from './recipes/save-with-picture.js';
import { startDeviceSync } from './sync/device-coordinator.js';

/** Opens this device's data and starts its background work, or sends a damaged device to recovery. */
export const startPlanner = async (): Promise<void> => {
	if (isBrowserRecoveryRequired()) {
		window.location.replace(localizeHref('/recovery'));
		return;
	}

	try {
		const database = await getBrowserDatabase();
		const recovery = await readRecoveryState(database);
		if (recovery.state === 'required') {
			database.close();
			throw new TypeError('Local recovery is required.');
		}
		startForegroundRecipeRetention(database);
		void linkRecipeFoods(database);
		void attachWaitingPhotos(database);
		void refreshBillingOnLoad(database, new URL(window.location.href));
		startDeviceSync(database);
		startPictureSync(database);
	} catch {
		clearBrowserDatabasePromises();
		markBrowserRecoveryRequired();
		window.location.replace(localizeHref('/recovery'));
	}
};
