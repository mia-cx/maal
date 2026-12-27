/**
 * Stands in for `seed/rows.ts` in the browser tests. Each test there opens a new database, and a real
 * browser took seconds to store thousands of rows. These are the foods those tests use, as the app
 * ships them. `full-catalog.spec.ts` installs everything.
 */
import * as shipped from '../../src/lib/domain/taxonomy/seed/rows.js';

const foodIds = new Set(['flour', 'onion', 'tomato']);

export const buildFoods = () => shipped.buildFoods().filter(({ id }) => foodIds.has(id));
export const buildFoodAliases = () =>
	shipped.buildFoodAliases().filter(({ foodId }) => foodIds.has(foodId));
export const buildFoodNames = () =>
	shipped.buildFoodNames().map(({ language, locales }) => ({
		language,
		locales: Object.fromEntries(
			Object.entries(locales).map(([locale, names]) => [
				locale,
				Object.fromEntries(Object.entries(names).filter(([foodId]) => foodIds.has(foodId)))
			])
		)
	}));
export const buildFoodWeights = () =>
	shipped.buildFoodWeights().filter(({ foodId }) => foodIds.has(foodId));
