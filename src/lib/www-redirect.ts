/**
 * The `https://maal.is` address for a `www.maal.is` one, or null on every other host.
 *
 * The Worker answers with it as a 301. Cloudflare serves the static app pages (`/plan`, `/menu`)
 * without calling the Worker, and `assets.run_worker_first` can only match paths, not hosts: listing
 * them there would make every page open on `maal.is` call the Worker, which free use must not do.
 * So those pages forward themselves from `hooks.client.ts`. They must not stay on `www`, because a
 * browser keeps local data per host and the plan would look empty.
 */
export const withoutWww = (address: string): string | null => {
	const url = new URL(address);
	if (url.hostname !== 'www.maal.is') return null;
	return `https://maal.is${url.pathname}${url.search}${url.hash}`;
};
