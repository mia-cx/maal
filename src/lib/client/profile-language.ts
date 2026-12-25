import { liveQuery } from 'dexie';

import { chosenLanguage, showLanguage } from '$lib/current-language.svelte.js';
import { languageFor } from '$lib/language.js';
import { baseLocale } from '$lib/paraglide/runtime';

import type { MaalDatabase } from './local/database.js';
import { readActiveProfile } from './local/profiles.js';

/**
 * Shows the active profile's language, else the device's, until someone chooses one. Resolves once
 * the profile is read, so that the first paint has the right language.
 */
export const followProfileLanguage = (database: MaalDatabase): Promise<void> =>
	new Promise((resolve, reject) => {
		liveQuery(() => readActiveProfile(database)).subscribe({
			next: (profile) => {
				if (!chosenLanguage()) {
					const languages = [...(profile ? [profile.locale] : []), ...navigator.languages];
					showLanguage(languageFor(languages) ?? baseLocale);
				}
				resolve();
			},
			error: reject
		});
	});
