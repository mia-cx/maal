import { writable } from 'svelte/store';

import type { MaalDatabase } from '$lib/client/local/database.js';
import { createTaxonomyPreferencesLiveQuery } from '$lib/client/taxonomy/live.js';
import { emptyTaxonomyPreferences } from '$lib/taxonomy/empty-preferences.js';
import type { EffectiveTaxonomyPreferences } from '$lib/taxonomy/preferences.js';

/** Null until they are read, so that no amount first shows in the recipe's unit and then jumps. */
export const taxonomyPreferencesStore = writable<EffectiveTaxonomyPreferences | null>(null);

export const bindTaxonomyPreferences = (
	database: MaalDatabase,
	params: { workosUserId: string; householdId: string; locale: string }
): (() => void) => {
	taxonomyPreferencesStore.set(null);
	const query = createTaxonomyPreferencesLiveQuery(database, params, () =>
		// Unless they were read before, amounts now show in the recipe's own units.
		taxonomyPreferencesStore.update((known) => known ?? emptyTaxonomyPreferences(params.locale))
	);
	// The query answers once at once, with a value that stands for "not read yet".
	let wasRead = false;
	const unsubscribe = query.subscribe((preferences) => {
		if (wasRead) taxonomyPreferencesStore.set(preferences);
		wasRead = true;
	});
	return unsubscribe;
};
