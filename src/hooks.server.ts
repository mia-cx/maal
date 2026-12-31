import { AsyncLocalStorage } from 'node:async_hooks';

import type { Handle, HandleServerError } from '@sveltejs/kit/hooks';
import { env, waitUntil } from 'cloudflare:workers';
import {
	followsPerson,
	languageFor,
	languagesInHeader,
	untranslatedAddress
} from '$lib/language.js';
import {
	deLocalizeUrl,
	getTextDirection,
	locales,
	overwriteServerAsyncLocalStorage,
	type Locale
} from '$lib/paraglide/runtime';
import * as m from '$lib/paraglide/messages.js';
import { paraglideMiddleware } from '$lib/paraglide/server';
import { canonicalOrigin, isPublicRoute } from '$lib/public-site';
import { reportError } from '$lib/server/observability/report-error.js';

/**
 * The language of each request. Paraglide would make this during the first one, after a wait. Two
 * requests that both wait then each make one, and the page of the first loses its language.
 */
const languages = new AsyncLocalStorage<{ locale?: Locale; origin?: string }>();
overwriteServerAsyncLocalStorage(languages);

/**
 * What `app.html` says when the app can't open, and its button. In every language, because the
 * planner's page is made during the build, for everyone.
 */
const notOpened = JSON.stringify(
	Object.fromEntries(
		locales.map((locale) => [
			locale,
			[m.app_not_opened({}, { locale }), m.menu_try_again({}, { locale })]
		])
	)
);

export const handleError: HandleServerError = ({ kind, error, event }) => {
	// Thrown on purpose by our own code, which already chose what to say.
	if (kind === 'app') return;
	const status = kind === 'unknown' ? 500 : error.status;
	const request = `[${status}] ${event.request.method} ${event.url.pathname}`;
	if (status < 500) {
		console.error(request);
		return;
	}
	console.error(request, error);
	reportError(error);
};

/**
 * For the pages where a person gives an agent access or uses an invite link: no other site may show
 * them in a frame and trick someone into a click, and no copy stays behind. `same-origin` keeps the
 * address private, and unlike `no-referrer` it still sends the `Origin` that SvelteKit checks on the
 * form.
 */
const privatePageHeaders = {
	'cache-control': 'no-store',
	'content-security-policy': "frame-ancestors 'none'",
	'x-frame-options': 'DENY',
	'referrer-policy': 'same-origin'
};

/** The headings and the text of every first screen. A font that comes later moves what is there. */
const firstFonts = /\/(?:lexend-latin-[57]00-normal|inter-latin-wght-normal)\.[^/]+\.woff2$/;

export const handle: Handle = async ({ event, resolve }) => {
	// The routes read the Worker's environment here, and the tests give them their own.
	if (!event.platform) Object.assign(event, { platform: { env, ctx: { waitUntil } } });

	const untranslated = event.request.method === 'GET' && untranslatedAddress(event.url);
	if (untranslated) {
		return new Response(null, { status: 307, headers: { location: untranslated.href } });
	}

	const indexable = event.url.origin === canonicalOrigin && isPublicRoute(event.route.id);
	const response = await paraglideMiddleware(event.request, ({ request, locale: ofAddress }) => {
		Object.assign(event, { request });
		// The server can't read a choice made on the device, so its pages follow the browser's languages.
		const locale =
			(followsPerson(deLocalizeUrl(event.url).pathname) &&
				languageFor(languagesInHeader(request.headers.get('accept-language')))) ||
			ofAddress;

		return languages.run({ locale, origin: event.url.origin }, () =>
			resolve(event, {
				preload: ({ type, path }) =>
					type === 'js' || type === 'css' || (type === 'font' && firstFonts.test(path)),
				transformPageChunk: ({ html }) => {
					const localized = html
						.replace('%paraglide.lang%', locale)
						.replace('%paraglide.dir%', getTextDirection(locale))
						.replace('%maal.not_opened%', () => notOpened);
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
	if (/^\/(?:authorize|invite)(?:\/|$)/.test(event.route.id ?? '')) {
		for (const [name, value] of Object.entries(privatePageHeaders)) headers.set(name, value);
	}
	return new Response(response.body, {
		status: response.status,
		statusText: response.statusText,
		headers
	});
};
