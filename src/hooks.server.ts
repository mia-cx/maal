import type { Handle } from '@sveltejs/kit';
import { getTextDirection } from '$lib/paraglide/runtime';
import { paraglideMiddleware } from '$lib/paraglide/server';
import { canonicalOrigin, isPublicRoute } from '$lib/public-site';

/**
 * For the pages where a person gives an agent access: no other site may show them in a frame and
 * trick someone into a click, and no copy stays behind. `same-origin` keeps the address private, and
 * unlike `no-referrer` it still sends the `Origin` that SvelteKit checks on the form.
 */
const connectPageHeaders = {
	'cache-control': 'no-store',
	'content-security-policy': "frame-ancestors 'none'",
	'x-frame-options': 'DENY',
	'referrer-policy': 'same-origin'
};

export const handle: Handle = async ({ event, resolve }) => {
	const indexable = event.url.origin === canonicalOrigin && isPublicRoute(event.route.id);
	const response = await paraglideMiddleware(event.request, ({ request, locale }) => {
		event.request = request;

		return resolve(event, {
			transformPageChunk: ({ html }) => {
				const localized = html
					.replace('%paraglide.lang%', locale)
					.replace('%paraglide.dir%', getTextDirection(locale));
				return indexable
					? localized
					: localized.replace('</head>', '<meta name="robots" content="noindex" /></head>');
			}
		});
	});

	if (
		indexable ||
		(event.url.origin === canonicalOrigin &&
			['/robots.txt', '/sitemap.xml'].includes(event.route.id ?? ''))
	)
		return response;

	const headers = new Headers(response.headers);
	headers.set('X-Robots-Tag', 'noindex');
	if (event.route.id?.startsWith('/authorize')) {
		for (const [name, value] of Object.entries(connectPageHeaders)) headers.set(name, value);
	}
	return new Response(response.body, {
		status: response.status,
		statusText: response.statusText,
		headers
	});
};
