import Dexie from 'dexie';
import { expect, onTestFinished, test } from 'vitest';

import { openMaalDatabase } from '$lib/client/local/database.js';
import {
	GLOBAL_FOOD_ALIAS_SEED,
	GLOBAL_FOOD_SEED,
	GLOBAL_FOOD_WEIGHT_SEED
} from '$lib/domain/taxonomy/global-seed.js';

test('a new device gets every food, with its names in all ten languages', async () => {
	const database = await openMaalDatabase(`full-catalog-${crypto.randomUUID()}`);
	onTestFinished(async () => {
		database.close();
		await Dexie.delete(database.name);
	});

	expect(await database.foods.count()).toBe(GLOBAL_FOOD_SEED.length);
	expect(await database.foodWeights.count()).toBe(GLOBAL_FOOD_WEIGHT_SEED.length);
	expect(await database.foodAliases.count()).toBe(GLOBAL_FOOD_ALIAS_SEED.length);
	const onions = await database.foodAliases.filter(({ foodId }) => foodId === 'onion').toArray();
	expect(new Set(onions.map(({ locale }) => locale.slice(0, 2)))).toEqual(
		new Set(['da', 'de', 'en', 'es', 'fr', 'it', 'nl', 'no', 'pt', 'sv'])
	);
});
