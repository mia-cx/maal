import { redirect } from '@sveltejs/kit';

import { loadSections } from '$lib/components/marketing/home/sections.js';
import type { BillingPrice } from '$lib/domain/billing/contracts.js';
import type { PageLoad } from './$types';

export const trailingSlash = 'always';

/**
 * Prices come from an endpoint, not a server load: a server load needs the network to open `/`, and
 * this page must also open offline. Without prices the rest of the page still works.
 */
const loadPrices = async (fetcher: typeof fetch): Promise<BillingPrice[]> => {
	try {
		const response = await fetcher('/api/billing/prices');
		if (response.ok) return await response.json();
		// SvelteKit only hands the server's answer to the browser once it is read. Otherwise the browser
		// asks again.
		await response.text();
		return [];
	} catch {
		return [];
	}
};

export const load: PageLoad = async ({ fetch, url }) => {
	if (url.searchParams.has('authSlot') && url.searchParams.has('authStatus')) {
		redirect(307, `/plan${url.search}`);
	}
	const [prices] = await Promise.all([loadPrices(fetch), loadSections()]);
	return { prices };
};
