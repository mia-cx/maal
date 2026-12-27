import { refreshBillingOnLoad } from './billing.js';
import type { MaalDatabase } from './local/database.js';
import { startPictureSync } from './pictures/sync.js';
import { linkRecipeFoods } from './recipes/food-links.js';
import { startForegroundRecipeRetention } from './recipes/retention.js';
import { attachWaitingPhotos } from './recipes/save-with-picture.js';
import { startDeviceSync } from './sync/device-coordinator.js';

/** The work nobody waits for: cleaning up, finishing earlier saves, and syncing. `url` opened the app. */
export const startBackgroundWork = (database: MaalDatabase, url: URL): void => {
	startForegroundRecipeRetention(database);
	void linkRecipeFoods(database);
	void attachWaitingPhotos(database);
	void refreshBillingOnLoad(database, url);
	startDeviceSync(database);
	startPictureSync(database);
};
