import 'fake-indexeddb/auto';

import Dexie from 'dexie';
import { uuidv7 } from 'uuidv7';
import { afterEach, expect, test, vi } from 'vitest';

import { openMaalDatabase, type MaalDatabase } from '$lib/client/local/database.js';
import { decodePortableArchive, exportPortableArchive } from '$lib/client/portability/archive.js';
import { commitPortableImport, planPortableImport } from '$lib/client/portability/import.js';
import { linkRecipeFoods } from '$lib/client/recipes/food-links.js';
import {
	createRecipeFromEditor,
	updateRecipeFromEditor,
	type RecipeEditorPatch
} from '$lib/client/recipes/index.js';
import { addFood } from '$lib/client/taxonomy/index.js';
import type { RecipeAggregate } from '$lib/domain/recipes/schema.js';
import type { RecipeVersion } from '$lib/domain/recipes/versions.js';

const databases: MaalDatabase[] = [];
afterEach(async () => {
	for (const database of databases) {
		database.close();
		await Dexie.delete(database.name);
	}
	databases.length = 0;
});

/** A new device, whose foods arrive only when `letFoodsArrive` runs. */
const newDevice = async (name = `food-links-${crypto.randomUUID()}`) => {
	const database = await openMaalDatabase(name, { waitForCatalog: false });
	databases.push(database);
	const { promise, resolve: letFoodsArrive } = Promise.withResolvers<void>();
	const bulkPut = database.foods.bulkPut.bind(database.foods);
	vi.spyOn(database.foods, 'bulkPut').mockImplementation(((rows: never) =>
		Dexie.Promise.resolve(promise).then(() => bulkPut(rows))) as never);
	return { database, letFoodsArrive };
};

const context = {
	authSlotId: 'slot-alice',
	ownerUserId: 'user_alice',
	originDeviceId: uuidv7()
} as const;

const bread = (
	...lines: { id?: string; amount?: string; item: string; foodId?: string }[]
): RecipeEditorPatch => ({
	title: 'Bread',
	description: null,
	imageUrl: null,
	sourceUrl: null,
	sourceSiteName: null,
	sourceAuthorName: null,
	sourcePublisherName: null,
	sourceIsBasedOnUrl: null,
	prepTimeMinutes: null,
	cookTimeMinutes: null,
	yield: null,
	ingredients: lines.map(({ id = null, amount = '2', item, foodId }) => ({
		id,
		amount,
		unit: 'cups',
		item,
		foodId
	})),
	instructions: []
});

const stored = async (database: MaalDatabase, id: string) =>
	(await database.recipes.get(id)) as unknown as RecipeAggregate;
const foodsOf = (recipe: RecipeAggregate | null) =>
	recipe?.ingredients.map(({ sourceFoodLabel, foodId }) => [sourceFoodLabel, foodId]);

test('a recipe saves while the foods install, and gets its links afterwards without a new edit', async () => {
	const { database, letFoodsArrive } = await newDevice();
	const saved = await createRecipeFromEditor(
		database,
		context,
		bread({ item: 'flour' }, { item: 'love' })
	);
	await expect(database.foods.count()).resolves.toBe(0);
	expect(saved.ingredients[0]).toMatchObject({ quantity: 2, unitId: 'cups', foodId: null });
	const before = await stored(database, saved.id);
	const outbox = await database.outbox.toArray();

	letFoodsArrive();
	await linkRecipeFoods(database);

	const after = await stored(database, saved.id);
	const linked = [
		['flour', 'flour'],
		['love', null]
	];
	expect(foodsOf(after)).toEqual(linked);
	// Only the links differ: no clock, revision, time, or upload of its own.
	expect({ ...after, ingredients: null }).toEqual({ ...before, ingredients: null });
	await expect(database.outbox.toArray()).resolves.toEqual(outbox);
	// A meal shows the recipe's version, which would otherwise keep the empty link for good.
	const versions = (await database.recipeVersions.toArray()) as unknown as RecipeVersion[];
	expect(versions.map(({ recipe }) => foodsOf(recipe))).toEqual([linked]);
});

test('links the words a person changed a line to, not the ones they replaced', async () => {
	const { database, letFoodsArrive } = await newDevice();
	const saved = await createRecipeFromEditor(database, context, bread({ item: 'flour' }));
	const id = saved.ingredients[0]!.id;
	const edited = await updateRecipeFromEditor(
		database,
		context,
		saved.id,
		bread({ id, item: 'sugar' })
	);

	letFoodsArrive();
	await linkRecipeFoods(database);

	const after = await stored(database, saved.id);
	expect(foodsOf(after)).toEqual([['sugar', 'sugar']]);
	expect(after.conflictClocks).toEqual(edited.conflictClocks);
});

test('an earlier version gets the food of its own words, also when the line changed since', async () => {
	const { database, letFoodsArrive } = await newDevice();
	const saved = await createRecipeFromEditor(database, context, bread({ item: 'flour' }));
	const id = saved.ingredients[0]!.id;
	await updateRecipeFromEditor(database, context, saved.id, bread({ id, item: 'sugar' }));

	letFoodsArrive();
	await linkRecipeFoods(database);

	const versions = (await database.recipeVersions.toArray()) as unknown as RecipeVersion[];
	expect(versions.map(({ recipe }) => foodsOf(recipe)).toSorted()).toEqual([
		[['flour', 'flour']],
		[['sugar', 'sugar']]
	]);
});

test('a line without a food is looked up again when its amount changes', async () => {
	const { database, letFoodsArrive } = await newDevice();
	letFoodsArrive();
	const saved = await createRecipeFromEditor(database, context, bread({ item: 'love' }));
	await linkRecipeFoods(database);
	expect(foodsOf(await stored(database, saved.id))).toEqual([['love', null]]);
	const love = await addFood(
		{ database, authSlotId: context.authSlotId, originDeviceId: context.originDeviceId },
		{ name: 'love', locale: 'en-US', submittedByUserId: context.ownerUserId, keptBy: null }
	);

	await updateRecipeFromEditor(
		database,
		context,
		saved.id,
		bread({ id: saved.ingredients[0]!.id, amount: '3', item: 'love' })
	);
	await linkRecipeFoods(database);

	expect(foodsOf(await stored(database, saved.id))).toEqual([['love', love]]);
});

test('a food someone picked is saved with the recipe, and linking the other lines leaves it', async () => {
	const { database, letFoodsArrive } = await newDevice();
	const own = await addFood(
		{ database, authSlotId: context.authSlotId, originDeviceId: context.originDeviceId },
		{ name: 'flour', locale: 'en-US', submittedByUserId: context.ownerUserId, keptBy: null }
	);
	const picked = { item: 'flour', foodId: own };

	const saved = await createRecipeFromEditor(database, context, bread(picked, { item: 'sugar' }));
	expect(foodsOf(saved)).toEqual([
		['flour', own],
		['sugar', null]
	]);
	// Picking it for a line that is already saved counts too.
	const edited = await updateRecipeFromEditor(
		database,
		context,
		saved.id,
		bread({ ...picked, id: saved.ingredients[0]!.id }, { ...picked, id: saved.ingredients[1]!.id })
	);
	expect(foodsOf(edited)).toEqual([
		['flour', own],
		['flour', own]
	]);
	const other = await createRecipeFromEditor(database, context, bread(picked, { item: 'sugar' }));

	letFoodsArrive();
	await linkRecipeFoods(database);

	expect(foodsOf(await stored(database, saved.id))).toEqual([
		['flour', own],
		['flour', own]
	]);
	expect(foodsOf(await stored(database, other.id))).toEqual([
		['flour', own],
		['sugar', 'sugar']
	]);
});

test('a backup restores on a new device whose foods are still installing', async () => {
	const profileId = uuidv7();
	const addAlice = (database: MaalDatabase) =>
		database.profiles.put({
			profileId,
			workosUserId: 'user_alice',
			displayName: 'Alice',
			email: 'alice@example.test',
			profilePictureUrl: null,
			locale: 'en-US',
			timezone: 'Europe/Amsterdam',
			pinSalt: null,
			pinVerifier: null,
			lockPolicy: 'none',
			lastUsedAt: '2026-08-21T12:00:00.000Z',
			authState: 'authenticated'
		});
	const old = await newDevice();
	await addAlice(old.database);
	old.letFoodsArrive();
	await createRecipeFromEditor(old.database, context, bread({ item: 'flour' }));
	await linkRecipeFoods(old.database);
	const archive = await decodePortableArchive(await exportPortableArchive(old.database, profileId));

	const { database, letFoodsArrive } = await newDevice();
	await addAlice(database);
	const planned = planPortableImport(database, archive, profileId);
	letFoodsArrive();
	await commitPortableImport(database, await planned);

	const [restored] = (await database.recipes.toArray()) as unknown as RecipeAggregate[];
	expect(foodsOf(restored!)).toEqual([['flour', 'flour']]);
});

test('a recipe saved before the tab closed gets its links at the next start', async () => {
	const { database } = await newDevice();
	const saved = await createRecipeFromEditor(database, context, bread({ item: 'flour' }));
	database.close();

	const { database: reopened, letFoodsArrive } = await newDevice(
		database.name.replace(/^maal-v2:/, '')
	);
	letFoodsArrive();
	await linkRecipeFoods(reopened);

	expect(foodsOf(await stored(reopened, saved.id))).toEqual([['flour', 'flour']]);
});
