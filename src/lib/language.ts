import { locales, type Locale } from '$lib/paraglide/runtime';
import { languageOf } from '$lib/taxonomy/aliases.js';

/** Every language, by its own name, for the places where someone picks one. */
export const languageNames: Readonly<Record<Locale, string>> = {
	en: 'English',
	nl: 'Nederlands',
	de: 'Deutsch',
	sv: 'Svenska',
	da: 'Dansk',
	no: 'Norsk',
	es: 'Español',
	fr: 'Français',
	it: 'Italiano',
	pt: 'Português'
};

/** Carries the language of a translated address to the planner, which has one address for all. */
const languageParam = 'language';

/** The app's language for someone who reads `tags`, best first. Both kinds of Norwegian are `no`. */
export const languageFor = (tags: readonly string[]): Locale | undefined => {
	for (const tag of tags) {
		const language = languageOf(tag) === 'nn' ? 'no' : languageOf(tag);
		const known = locales.find((locale) => locale === language);
		if (known) return known;
	}
};

/** The languages in an `Accept-Language` header, best first. */
export const languagesInHeader = (header: string | null): string[] =>
	(header ?? '')
		.split(',')
		.map((part) => {
			const [tag = '', ...parameters] = part.trim().split(';');
			const weight = parameters.map((value) => /^\s*q=([\d.]+)$/.exec(value)?.[1]).find(Boolean);
			return { tag, weight: weight === undefined ? 1 : Number(weight) };
		})
		.filter(({ tag, weight }) => tag !== '' && weight > 0)
		.toSorted((left, right) => right.weight - left.weight)
		.map(({ tag }) => tag);

/**
 * Whether a page shows the person's own language. The homepage has an address per language instead,
 * and the legal pages exist in English only.
 */
export const followsPerson = (pathname: string): boolean =>
	pathname !== '/' && !/^\/legal(?:\/|$)/.test(pathname);

/**
 * Where a translated address leads: `/nl/plan` is the planner in Dutch. Only the homepage has real
 * addresses per language, so it gives `null`, like an address without a language.
 */
export const untranslatedAddress = (url: URL): URL | null => {
	const [, first, ...rest] = url.pathname.split('/');
	const language = locales.find((locale) => locale === first);
	// Without empty parts, or `/nl//elsewhere.com` would lead to another site.
	const path = rest.filter(Boolean).join('/');
	if (!language || !path) return null;
	const target = new URL(`/${path}${url.search}`, url.origin);
	target.searchParams.set(languageParam, language);
	return target;
};

/** Takes the language out of an address, so it doesn't stay behind in the address bar. */
export const takeLanguage = (address: URL): { language: Locale | undefined; url: URL } => {
	const url = new URL(address);
	const value = url.searchParams.get(languageParam);
	url.searchParams.delete(languageParam);
	return { language: locales.find((locale) => locale === value), url };
};
