import type { ClientInit } from '@sveltejs/kit';

import {
	clearBrowserDatabasePromises,
	getBrowserDatabase,
	isBrowserRecoveryRequired,
	markBrowserRecoveryRequired
} from '$lib/client/local/browser.js';
import { refreshBillingOnLoad } from '$lib/client/billing.js';
import { readRecoveryState } from '$lib/client/local/recovery.js';
import { linkRecipeFoods } from '$lib/client/recipes/food-links.js';
import { startForegroundRecipeRetention } from '$lib/client/recipes/retention.js';
import { deLocalizeUrl, localizeHref } from '$lib/paraglide/runtime';
import { Locale } from '$lib/paraglide.svelte';
import { withoutWww } from '$lib/www-redirect.js';

export const init: ClientInit = async () => {
	const canonical = withoutWww(window.location.href);
	if (canonical) {
		window.location.replace(canonical);
		return;
	}

	new Locale();
	const pathname = deLocalizeUrl(new URL(window.location.href)).pathname;
	if (pathname === '/' || pathname === '/recovery') return;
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
		void refreshBillingOnLoad(database, new URL(window.location.href));
		// The homepage never syncs, so it doesn't download this. Not awaited: a failed download isn't
		// damaged data, and must not send anyone to recovery.
		void import('$lib/client/sync/device-coordinator.js').then(({ startDeviceSync }) =>
			startDeviceSync(database)
		);
	} catch {
		clearBrowserDatabasePromises();
		markBrowserRecoveryRequired();
		window.location.replace(localizeHref('/recovery'));
	}
};
