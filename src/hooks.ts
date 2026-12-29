import type { Reroute } from '@sveltejs/kit/hooks';
import { untranslatedAddress } from '$lib/language';
import { deLocalizeUrl } from '$lib/paraglide/runtime';

/**
 * Shows the homepage at its address in every language. Other translated addresses stay as they are,
 * so that `handle` can redirect them. SvelteKit would answer with a stored page before it runs.
 */
export const reroute: Reroute = ({ url }) =>
	untranslatedAddress(url) ? undefined : deLocalizeUrl(url).pathname;
