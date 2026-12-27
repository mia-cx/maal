import type { EffectiveTaxonomyPreferences } from './preferences.js';

/** The catalog's own names and units. Kept apart from the schema, which the homepage doesn't need. */
export const emptyTaxonomyPreferences = (locale = 'en-US'): EffectiveTaxonomyPreferences => ({
	locale,
	units: {},
	unitNames: [],
	unitLabels: {},
	unitChoices: {},
	regionalUnits: {},
	foods: {},
	foodPreferences: {}
});
