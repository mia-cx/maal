import { redirect } from '@sveltejs/kit';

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
		// Read the body of an error too. SvelteKit only hands the server's answer to the browser once it
		// is read, and otherwise the browser asks again.
		const body = await response.json();
		return response.ok ? body : [];
	} catch {
		return [];
	}
};

export const load: PageLoad = async ({ fetch, url }) => {
	if (url.searchParams.has('authSlot') && url.searchParams.has('authStatus')) {
		redirect(307, `/plan${url.search}`);
	}
	return { prices: await loadPrices(fetch) };
};
