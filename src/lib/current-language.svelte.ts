import { baseLocale, overwriteGetLocale, toLocale, type Locale } from '$lib/paraglide/runtime';

const storageKey = 'maal:language';

/** What the page shows. Everything on screen follows it at once, without a reload. */
let current = $state<Locale>(baseLocale);
/** A choice made since this page opened. It also holds when the browser can't store it. */
let chosenHere: Locale | undefined;

/** Shows a language for now. A choice someone made comes back the next time, this doesn't. */
export const showLanguage = (language: Locale): void => {
	current = language;
	// The browser styles the whole page again for this, also when nothing changes.
	if (document.documentElement.lang !== language) document.documentElement.lang = language;
};

/** Sets the first language, before anything is painted. */
export const startLanguage = (language: Locale): void => {
	overwriteGetLocale(() => current);
	showLanguage(language);
};

/** The language someone chose on this device, on the homepage or in the settings. */
export const chosenLanguage = (): Locale | undefined => {
	if (chosenHere) return chosenHere;
	try {
		return toLocale(localStorage.getItem(storageKey));
	} catch {
		// The browser blocks storage. Then the language comes from the profile or the device.
		return undefined;
	}
};

/** Keeps a choice on this device. It wins over the language of any profile. */
export const rememberLanguage = (language: Locale): void => {
	chosenHere = language;
	try {
		localStorage.setItem(storageKey, language);
	} catch {
		// The browser blocks storage, so the choice lasts as long as the page.
	}
};

export const chooseLanguage = (language: Locale): void => {
	rememberLanguage(language);
	showLanguage(language);
};
