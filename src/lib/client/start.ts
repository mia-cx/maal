import { refreshBillingOnLoad } from './billing.js';
import {
	clearBrowserDatabasePromises,
	getBrowserDatabase,
	isBrowserRecoveryRequired,
	markBrowserRecoveryRequired
} from './local/browser.js';
import { readRecoveryState } from './local/recovery.js';
import { startPictureSync } from './pictures/sync.js';
import { followProfileLanguage } from './profile-language.js';
import { linkRecipeFoods } from './recipes/food-links.js';
import { startForegroundRecipeRetention } from './recipes/retention.js';
import { attachWaitingPhotos } from './recipes/save-with-picture.js';
import { startDeviceSync } from './sync/device-coordinator.js';

/**
 * Opens this device's data and starts its background work, or sends a damaged device to recovery.
 * A `personal` page also shows the active profile's language.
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
		startForegroundRecipeRetention(database);
		void linkRecipeFoods(database);
		void attachWaitingPhotos(database);
		void refreshBillingOnLoad(database, new URL(window.location.href));
		startDeviceSync(database);
		startPictureSync(database);
	} catch {
		clearBrowserDatabasePromises();
		markBrowserRecoveryRequired();
		window.location.replace('/recovery');
	}
};
