import type { ClientInit, HandleClientError } from '@sveltejs/kit/hooks';

import { chosenLanguage, rememberLanguage, startLanguage } from '$lib/current-language.svelte.js';
import { afterFirstScreen } from '$lib/first-screen.js';
import { followsPerson, languageFor, takeLanguage } from '$lib/language.js';
import { baseLocale, deLocalizeUrl, toLocale } from '$lib/paraglide/runtime';
import { withoutWww } from '$lib/www-redirect.js';

/** Sends an error to Sentry. A build without a `VITE_SENTRY_DSN` doesn't contain the code for it. */
const report = (error: unknown): void => {
	if (!import.meta.env.VITE_SENTRY_DSN) return;
	// The browser hides the error of a script from another site.
	if (!error) return;
	// A report that can't load or leave, such as offline, is dropped and never becomes an error itself.
	import('$lib/client/report-error.js')
		.then(({ reportError }) => reportError(error))
		.catch(() => {});
};

if (import.meta.env.VITE_SENTRY_DSN) {
	window.addEventListener('error', (event) => report(event.error));
	window.addEventListener('unhandledrejection', (event) => report(event.reason));
}

export const handleError: HandleClientError = ({ kind, error }) => {
	// Thrown on purpose by our own code, such as for a page that is not there.
	if (kind === 'app') return;
	console.error(error);
	if (kind !== 'framework' || error.status !== 404) report(error);
};

/** Makes the app work offline. It downloads the whole app, so it waits until this page is there. */
const registerServiceWorker = async (): Promise<void> => {
	if (!('serviceWorker' in navigator)) return;
	await afterFirstScreen();
	await navigator.serviceWorker.register('/service-worker.js', {
		type: import.meta.env.DEV ? 'module' : 'classic'
	});
};

export const init: ClientInit = async () => {
	const canonical = withoutWww(window.location.href);
	if (canonical) {
		window.location.replace(canonical);
		return;
	}
	// A browser can refuse, such as in a private window. Then everything else still works.
	void registerServiceWorker().catch((error) => console.warn('No offline use here.', error));

	const { language, url } = takeLanguage(new URL(window.location.href));
	if (language) {
		rememberLanguage(language);
		window.history.replaceState(window.history.state, '', url);
	}

	const { pathname } = deLocalizeUrl(url);
	const personal = followsPerson(pathname);
	const pageLanguage = toLocale(document.documentElement.lang) ?? baseLocale;
	const chosen = chosenLanguage();
	// Someone who reads the homepage in Dutch goes on in Dutch. English is what it opens in, so that
	// says nothing about them yet.
	if (!personal && !chosen && pageLanguage !== baseLocale) rememberLanguage(pageLanguage);
	startLanguage(
		personal ? (chosen ?? languageFor(navigator.languages) ?? baseLocale) : pageLanguage
	);

	if (pathname === '/' || pathname === '/recovery') return;
	// Loaded here, so that the homepage doesn't download the database and the sync engine.
	const { startPlanner } = await import('$lib/client/start.js');
	await startPlanner({ personal });
};
