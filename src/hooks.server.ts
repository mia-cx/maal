import type { Handle, HandleServerError } from '@sveltejs/kit';
import {
	followsPerson,
	languageFor,
	languagesInHeader,
	untranslatedAddress
} from '$lib/language.js';
import { deLocalizeUrl, getTextDirection, serverAsyncLocalStorage } from '$lib/paraglide/runtime';
import { paraglideMiddleware } from '$lib/paraglide/server';
import { canonicalOrigin, isPublicRoute } from '$lib/public-site';
import { reportError } from '$lib/server/observability/report-error.js';

export const handleError: HandleServerError = ({ error, event, status }) => {
	const request = `[${status}] ${event.request.method} ${event.url.pathname}`;
	if (status < 500) {
		console.error(request);
		return;
	}
	console.error(request, error);
	reportError(error);
};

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
	const untranslated = event.request.method === 'GET' && untranslatedAddress(event.url);
	if (untranslated) {
		return new Response(null, { status: 307, headers: { location: untranslated.href } });
	}

	const indexable = event.url.origin === canonicalOrigin && isPublicRoute(event.route.id);
	const response = await paraglideMiddleware(event.request, ({ request, locale: ofAddress }) => {
		event.request = request;
		// The server can't read a choice made on the device, so its pages follow the browser's languages.
		const locale =
			(followsPerson(deLocalizeUrl(event.url).pathname) &&
				languageFor(languagesInHeader(request.headers.get('accept-language')))) ||
			ofAddress;

		return serverAsyncLocalStorage!.run({ locale, origin: event.url.origin }, () =>
			resolve(event, {
				transformPageChunk: ({ html }) => {
					const localized = html
						.replace('%paraglide.lang%', locale)
						.replace('%paraglide.dir%', getTextDirection(locale));
					return indexable
						? localized
						: localized.replace('</head>', '<meta name="robots" content="noindex" /></head>');
				}
			})
		);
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
