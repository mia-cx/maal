/**
 * Every catalog row that ships with the app. The food names take 100 KB, too much for the first
 * download, so the app loads this module only to install the foods. The markers let the bundler drop
 * a plain import of it where nothing is used. `pnpm perf:budget` fails when it ends up in the first
 * download anyway. `seed/units.ts` holds the units apart, because settings need them at once.
 */
import { buildFoodAliases, buildFoods, buildFoodWeights } from './seed/rows.js';

export { GLOBAL_UNIT_ALIAS_SEED, GLOBAL_UNIT_SEED, type UnitId } from './seed/units.js';

export const GLOBAL_FOOD_SEED = /* @__PURE__ */ buildFoods();
export const GLOBAL_FOOD_ALIAS_SEED = /* @__PURE__ */ buildFoodAliases();
export const GLOBAL_FOOD_WEIGHT_SEED = /* @__PURE__ */ buildFoodWeights();
