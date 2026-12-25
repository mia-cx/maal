import { describe, expect, it } from 'vitest';

import { languageFor, languagesInHeader, takeLanguage, untranslatedAddress } from './language';

describe('languageFor', () => {
	it.each([
		{ tags: ['nl-BE', 'fr'], language: 'nl' },
		{ tags: ['fi-FI', 'sv-FI'], language: 'sv' },
		{ tags: ['nb-NO'], language: 'no' },
		{ tags: ['nn-NO'], language: 'no' },
		{ tags: ['ja'], language: undefined }
	])('picks $language for $tags', ({ tags, language }) => {
		expect(languageFor(tags)).toBe(language);
	});
});

describe('languagesInHeader', () => {
	it.each([
		{ header: 'fr;q=0.5, nl-NL, en;q=0.9', languages: ['nl-NL', 'en', 'fr'] },
		{ header: 'de, en;q=0', languages: ['de'] },
		{ header: null, languages: [] }
	])('reads $header', ({ header, languages }) => {
		expect(languagesInHeader(header)).toEqual(languages);
	});
});

describe('untranslatedAddress', () => {
	it.each([
		{ from: '/nl/plan', to: 'https://maal.is/plan?language=nl' },
		{ from: '/de/invite?code=abc', to: 'https://maal.is/invite?code=abc&language=de' },
		// A path that starts with two slashes is another site.
		{ from: '/nl//elsewhere.com', to: 'https://maal.is/elsewhere.com?language=nl' },
		{ from: '/nl/', to: undefined },
		{ from: '/plan', to: undefined },
		{ from: '/nlx/plan', to: undefined }
	])('leads $from to $to', ({ from, to }) => {
		expect(untranslatedAddress(new URL(`https://maal.is${from}`))?.href).toBe(to);
	});
});

describe('takeLanguage', () => {
	it('leaves the rest of the address alone', () => {
		const { language, url } = takeLanguage(
			new URL('https://maal.is/plan?settings=account&language=nl#top')
		);
		expect(language).toBe('nl');
		expect(url.href).toBe('https://maal.is/plan?settings=account#top');
	});

	it('ignores a language the app does not have', () => {
		expect(takeLanguage(new URL('https://maal.is/plan?language=xx')).language).toBeUndefined();
	});
});
