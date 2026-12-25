import type { ClientInit } from '@sveltejs/kit';

import { deLocalizeUrl } from '$lib/paraglide/runtime';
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
	// Loaded here, so that the homepage doesn't download the database and the sync engine.
	const { startPlanner } = await import('$lib/client/start.js');
	await startPlanner();
};
