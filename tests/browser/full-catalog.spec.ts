import Dexie from 'dexie';
import { expect, onTestFinished, test } from 'vitest';

import { openMaalDatabase } from '$lib/client/local/database.js';
import {
	getFoodAliases,
	getUnitAliases,
	readFoodAliases,
	readUnitAliases
} from '$lib/client/taxonomy/alias-names.js';
import {
	GLOBAL_FOOD_ALIAS_SEED,
	GLOBAL_FOOD_SEED,
	GLOBAL_FOOD_WEIGHT_SEED,
	GLOBAL_UNIT_ALIAS_SEED
} from '$lib/domain/taxonomy/global-seed.js';

test('a new device gets every food, with its names in all ten languages', async () => {
	const database = await openMaalDatabase(`full-catalog-${crypto.randomUUID()}`);
	onTestFinished(async () => {
		database.close();
		await Dexie.delete(database.name);
	});

	expect(await database.foods.count()).toBe(GLOBAL_FOOD_SEED.length);
	expect(await database.foodWeights.count()).toBe(GLOBAL_FOOD_WEIGHT_SEED.length);
	// Preferences and corrections hold the ID of a name, so each one must find the same row as in D1.
	const ids = GLOBAL_FOOD_ALIAS_SEED.map(({ id }) => id);
	expect(await getFoodAliases(database, ids)).toEqual(GLOBAL_FOOD_ALIAS_SEED);
	const unitIds = GLOBAL_UNIT_ALIAS_SEED.map(({ id }) => id);
	expect(await getUnitAliases(database, unitIds)).toEqual(GLOBAL_UNIT_ALIAS_SEED);
	expect(await readUnitAliases(database)).toHaveLength(GLOBAL_UNIT_ALIAS_SEED.length);
	const names = await readFoodAliases(database);
	expect(names).toHaveLength(GLOBAL_FOOD_ALIAS_SEED.length);
	const onions = names.filter(({ foodId }) => foodId === 'onion');
	expect(new Set(onions.map(({ locale }) => locale.slice(0, 2)))).toEqual(
		new Set(['da', 'de', 'en', 'es', 'fr', 'it', 'nl', 'no', 'pt', 'sv'])
	);
});
