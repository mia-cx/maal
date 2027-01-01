import 'fake-indexeddb/auto';

import Dexie from 'dexie';
import { uuidv7 } from 'uuidv7';
import { afterEach, describe, expect, test } from 'vitest';

import {
	openMaalDatabase,
	type LocalStoreName,
	type MaalDatabase
} from '$lib/client/local/database.js';
import { exportRecoveryArchives } from '$lib/client/local/recovery-export.js';
import { planRecipeAsMeal, saveMealCheckIn, updateMealHeader } from '$lib/client/meals/index.js';
import {
	commitPortableImport,
	decodePortableArchive,
	planPortableImport
} from '$lib/client/portability/index.js';
import { createRecipeFromEditor } from '$lib/client/recipes/index.js';
import type { PortableArchive } from '$lib/domain/portability/schema.js';
import type { UserFoodPreference } from '$lib/domain/taxonomy/schema.js';

import { signIn } from '../fixtures/local-member.js';

const databases: MaalDatabase[] = [];
const at = '2026-08-21T10:00:00.000Z' as const;
const metadata = {
	schemaVersion: 1 as const,
	revision: 1,
	createdAt: at,
	updatedAt: at,
	deletedAt: null,
	conflictClocks: {}
};
const userId = 'user_alice';
const householdId = 'org_family';

const openDatabase = async () => {
	const database = await openMaalDatabase(`recovery-archives-${crypto.randomUUID()}`);
	databases.push(database);
	return database;
};

afterEach(async () => {
	for (const database of databases) {
		database.close();
		await Dexie.delete(database.name);
	}
	databases.length = 0;
});

const seedProfile = async (database: MaalDatabase, workosUserId = userId) => {
	const profileId = uuidv7();
	await database.profiles.put({
		profileId,
		workosUserId,
		displayName: 'Alice',
		email: 'alice@example.test',
		profilePictureUrl: null,
		locale: 'en-US',
		timezone: 'Europe/Amsterdam',
		pinSalt: 'secret-salt',
		pinVerifier: 'secret-verifier',
		lockPolicy: 'pin',
		lastUsedAt: at,
		authState: 'authenticated'
	});
	return profileId;
};

const seedContent = async (database: MaalDatabase) => {
	const profileId = await seedProfile(database);
	await signIn(database);
	await database.households.put({
		...metadata,
		householdId,
		name: 'Family kitchen',
		locale: 'en-US',
		timezone: 'Europe/Amsterdam',
		weekStartsOn: 1,
		defaultPlannedYield: 4,
		preferredDinnerTime: '18:00',
		stalenessThresholdMinutes: 180,
		createdByUserId: userId,
		deletionState: 'active',
		localOnly: false
	});
	await database.memberships.put({
		membershipId: uuidv7(),
		householdId,
		workosUserId: userId,
		roleSlug: 'admin',
		permissions: ['households:write', 'recipes:read', 'recipes:write', 'meals:read', 'meals:write'],
		status: 'active',
		directoryManaged: false,
		workosCreatedAt: at,
		lastVerifiedAt: at,
		updatedAt: at,
		detachedAt: null,
		denialCode: null,
		source: 'workos'
	});
	await database.householdAppliances.put({
		...metadata,
		id: uuidv7(),
		householdId,
		appliance: 'stovetop',
		available: true,
		notes: null
	});
	const recipe = await createRecipeFromEditor(
		database,
		{
			authSlotId: 'slot-alice',
			ownerUserId: userId,
			originDeviceId: uuidv7(),
			occurredAt: at
		},
		{
			title: 'Readable soup',
			description: 'Keep the text',
			imageUrl: null,
			sourceUrl: null,
			sourceSiteName: null,
			sourceAuthorName: null,
			sourcePublisherName: null,
			sourceIsBasedOnUrl: null,
			prepTimeMinutes: 5,
			cookTimeMinutes: 20,
			yield: 4,
			ingredients: [{ id: null, amount: '1', unit: 'cup', item: 'water' }],
			instructions: [{ id: null, position: 1, text: 'Simmer gently.' }]
		}
	);
	await database.recipes.update(recipe.id, { savedFromHouseholdId: householdId });
	const context = {
		authSlotId: 'slot-alice',
		householdId,
		reporterUserId: userId,
		originDeviceId: uuidv7(),
		occurredAt: at
	};
	const planned = await planRecipeAsMeal(database, context, recipe.id, { date: '2026-08-22' });
	// Its first edit makes it a meal copy, which holds the content these repairs look at.
	const meal = await updateMealHeader(database, context, planned.id, {
		title: planned.title,
		description: planned.description,
		cookTimeMinutes: planned.cookTimeMinutes
	});
	await saveMealCheckIn(database, context, meal.id, {
		status: 'cooked',
		verdict: 'repeat',
		cookTimeMinutes: 20,
		reason: 'Keep the verdict'
	});
	return { profileId, recipe, meal };
};

const inReview = (submittedByUserId = userId) =>
	({
		...metadata,
		status: 'in_review',
		source: 'community',
		submittedByUserId,
		householdId: null,
		correctsId: null
	}) as const;
const food = (id: string, submittedByUserId = userId) => ({
	...inReview(submittedByUserId),
	id,
	defaultMeasureUnitId: null as string | null,
	defaultMeasureBaseUnitId: null as string | null,
	mergedIntoId: null
});
const unit = (id: string, baseUnitId = 'grams') => ({
	...inReview(),
	id,
	baseUnitId,
	toBaseFactor: 1,
	toBaseOffset: 0
});
const alias = (id: string, name: string) => ({
	...inReview(),
	id,
	alias: name,
	pluralAlias: null,
	locale: 'en-US',
	sourceDomain: null,
	defaultForLocale: false
});

const restoreFresh = async (archive: PortableArchive, workosUserId = userId) => {
	const target = await openDatabase();
	const profileId = await seedProfile(target, workosUserId);
	const plan = await planPortableImport(target, archive, profileId);
	expect(plan.unresolvedCollisionIds).toEqual([]);
	await commitPortableImport(target, plan);
	return target;
};

const unreadableStore = (source: MaalDatabase, store: LocalStoreName) => ({
	name: source.name,
	table: <T, TKey, TInsertType = T>(name: string) => {
		if (name === store) throw new Error(`Unreadable ${store}`);
		return source.table<T, TKey, TInsertType>(name);
	}
});

describe('recovery archive reference closure', () => {
	test('repairs optional dependencies, prunes required dependencies, and retains readable content', async () => {
		const source = await openDatabase();
		const { recipe, meal } = await seedContent(source);
		const missingFood = uuidv7();
		const missingUnit = uuidv7();
		const orphanUnit = uuidv7();
		const goodFood = uuidv7();
		const foodAlias = uuidv7();
		const missingAlias = uuidv7();
		await source.foods.put({ ...food(missingFood), mergedIntoId: missingFood });
		await source.units.bulkPut([
			{ ...unit(missingUnit), toBaseFactor: NaN },
			unit(orphanUnit, missingUnit)
		]);
		await source.foods.put({
			...food(goodFood),
			defaultMeasureUnitId: orphanUnit,
			defaultMeasureBaseUnitId: 'grams'
		});
		await source.foodAliases.bulkPut([
			{
				...alias(foodAlias, 'Readable alias'),
				foodId: goodFood,
				defaultMeasureUnitId: missingUnit,
				defaultMeasureBaseUnitId: 'grams'
			},
			{
				...alias(missingAlias, 'Dangling alias'),
				foodId: missingFood,
				defaultMeasureUnitId: null,
				defaultMeasureBaseUnitId: null
			}
		]);
		await source.unitAliases.put({
			...alias(uuidv7(), 'Dangling unit'),
			unitId: orphanUnit,
			baseUnitId: 'grams'
		});
		await source.foodWeights.bulkPut([
			{ ...inReview(), id: uuidv7(), foodId: goodFood, unitId: 'cups', grams: 120 },
			{ ...inReview(), id: uuidv7(), foodId: missingFood, unitId: 'cups', grams: 120 }
		]);
		await source.userFoodPreferences.bulkPut([
			{
				...metadata,
				id: uuidv7(),
				workosUserId: userId,
				foodId: missingFood,
				preference: 'like'
			},
			{
				...metadata,
				id: uuidv7(),
				workosUserId: userId,
				foodId: goodFood,
				preference: 'like',
				// From an older app.
				reason: 'secret-reason'
			} as UserFoodPreference
		]);
		await source.userFoodDisplayPreferences.put({
			...metadata,
			id: uuidv7(),
			workosUserId: userId,
			foodId: goodFood,
			locale: 'en-US',
			preferredFoodAliasId: missingAlias,
			preferredMeasureUnitId: missingUnit,
			preferredMeasureBaseUnitId: 'grams'
		});
		await source.userUnitDisplayPreferences.bulkPut([
			{
				...metadata,
				id: uuidv7(),
				workosUserId: userId,
				baseUnitId: 'grams',
				locale: 'en-US',
				preferredUnitId: orphanUnit,
				preferredUnitAliasId: null
			},
			{
				...metadata,
				id: uuidv7(),
				workosUserId: userId,
				baseUnitId: 'milliliters',
				locale: 'en-US',
				preferredUnitId: 'cups',
				preferredUnitAliasId: uuidv7()
			}
		]);
		const ingredients = recipe.ingredients.map((row) => ({
			...row,
			foodId: missingFood,
			unitId: orphanUnit,
			baseUnitId: 'grams',
			quantity: 10
		}));
		await source.recipes.update(recipe.id, { ingredients, deletedAt: at });
		await source.meals.update(meal.id, { ingredients, sourceRecipeId: uuidv7() });
		const recovery = await exportRecoveryArchives(source);
		expect(recovery.skipped).toEqual({
			foods: 1,
			units: 2,
			foodAliases: 1,
			unitAliases: 1,
			foodWeights: 1,
			userFoodPreferences: 1,
			userUnitDisplayPreferences: 1
		});
		expect(recovery.repaired).toEqual({
			foods: 1,
			foodAliases: 1,
			userFoodDisplayPreferences: 1,
			userUnitDisplayPreferences: 1,
			recipes: 1,
			meals: 1
		});
		const archive = await decodePortableArchive(recovery.archives[0]!.blob);
		expect(JSON.stringify(archive)).not.toContain('secret-');
		expect(archive.deletedRecipes?.recipes[0]?.ingredients[0]).toMatchObject({
			originalText: recipe.ingredients[0]!.originalText,
			foodId: null,
			unitId: null,
			baseUnitId: null,
			// The amount is the recipe's own, so it outlives its unit.
			quantity: 10
		});
		expect(archive.taxonomy.foods[0]).toMatchObject({
			id: goodFood,
			defaultMeasureUnitId: null,
			defaultMeasureBaseUnitId: null
		});
		expect(archive.preferences.userFoodDisplayPreferences[0]).toMatchObject({
			preferredFoodAliasId: null,
			preferredMeasureUnitId: null,
			preferredMeasureBaseUnitId: null
		});
		expect(archive.preferences.userUnitDisplayPreferences[0]).toMatchObject({
			preferredUnitId: 'cups',
			preferredUnitAliasId: null
		});
		const target = await restoreFresh(archive);
		await expect(target.recipes.get(recipe.id)).resolves.toMatchObject({
			title: 'Readable soup',
			deletedAt: at
		});
		await expect(target.meals.count()).resolves.toBe(1);
		await expect(target.mealCheckIns.count()).resolves.toBe(1);
		for (const store of [target.foods, target.foodWeights]) {
			await expect(store.where('submittedByUserId').above('').count()).resolves.toBe(1);
		}
		await expect(target.units.where('submittedByUserId').equals(userId).count()).resolves.toBe(0);
	});

	test.each(['households', 'meals', 'units', 'foods'] as const)(
		'restores archives when %s is unreadable',
		async (store) => {
			const source = await openDatabase();
			const { recipe } = await seedContent(source);
			const foodId = uuidv7();
			const unitId = uuidv7();
			await source.units.put(unit(unitId));
			await source.foods.put({
				...food(foodId),
				defaultMeasureUnitId: unitId,
				defaultMeasureBaseUnitId: 'grams'
			});
			await source.userFoodPreferences.put({
				...metadata,
				id: uuidv7(),
				workosUserId: userId,
				foodId,
				preference: 'like'
			});
			const recovery = await exportRecoveryArchives(unreadableStore(source, store));
			expect(recovery.unreadable).toEqual([store]);
			const archive = await decodePortableArchive(recovery.archives[0]!.blob);
			if (store === 'units') {
				// Shipped units come back with the app, so only the submitted one is lost.
				expect(archive.recipes.recipes[0]?.ingredients[0]?.unitId).toBe('cups');
				expect(recovery.skipped).toEqual({});
				expect(recovery.repaired).toEqual({ foods: 1 });
				expect(archive.taxonomy.foods[0]).toMatchObject({
					defaultMeasureUnitId: null,
					defaultMeasureBaseUnitId: null
				});
			}
			if (store === 'households') {
				expect(recovery.skipped).toEqual({
					memberships: 1,
					householdAppliances: 1,
					meals: 1
				});
				expect(recovery.repaired).toEqual({
					recipes: 1,
					mealCheckIns: 1
				});
				expect(archive.recipes.recipes[0]?.savedFromHouseholdId).toBeNull();
			}
			if (store === 'meals') {
				expect(recovery.skipped).toEqual({});
				expect(recovery.repaired).toEqual({ mealCheckIns: 1 });
			}
			if (store === 'foods') expect(recovery.skipped.userFoodPreferences).toBe(1);
			const target = await restoreFresh(archive);
			await expect(target.recipes.get(recipe.id)).resolves.toMatchObject({
				title: 'Readable soup'
			});
			await expect(target.meals.count()).resolves.toBe(
				store === 'households' || store === 'meals' ? 0 : 1
			);
			await expect(target.mealCheckIns.count()).resolves.toBe(1);
		}
	);

	test('discovers a recipe-less user from user-scoped rows, not cached household members', async () => {
		const source = await openDatabase();
		const { profileId, recipe, meal } = await seedContent(source);
		await source.recipes.delete(recipe.id);
		await source.profiles.delete(profileId);
		await source.userAttributions.bulkPut([
			{ workosUserId: userId, displayName: 'Recovered Alice', profilePictureUrl: null },
			{ workosUserId: 'user_remote', displayName: 'Other member', profilePictureUrl: null }
		]);
		await source.meals.update(meal.id, { plannedCookUserId: 'user_remote' });
		const membership = (await source.memberships.toArray())[0]!;
		await source.memberships.put({
			...membership,
			membershipId: uuidv7(),
			workosUserId: 'user_remote'
		});
		await source.mealCheckIns.put({
			...metadata,
			id: uuidv7(),
			reporterUserId: 'user_remote',
			mealId: null,
			verdict: 'neutral',
			cookTimeMinutes: null,
			reason: null
		});
		await source.userUnitDisplayPreferences.put({
			...metadata,
			id: uuidv7(),
			workosUserId: userId,
			baseUnitId: 'grams',
			locale: 'en-US',
			preferredUnitId: 'grams',
			preferredUnitAliasId: null
		});
		const recovery = await exportRecoveryArchives(source);
		expect(recovery.skipped).toEqual({});
		expect(recovery.repaired).toEqual({});
		expect(recovery.archives.map((row) => [row.workosUserId, row.displayName])).toEqual([
			[userId, 'Recovered Alice']
		]);
		const archive = await decodePortableArchive(recovery.archives[0]!.blob);
		expect(archive.users.users.find((row) => row.workosUserId === 'user_remote')).toMatchObject({
			displayName: 'Other member'
		});
		const target = await restoreFresh(archive);
		await expect(target.recipes.count()).resolves.toBe(0);
		await expect(target.meals.count()).resolves.toBe(1);
		await expect(target.userUnitDisplayPreferences.count()).resolves.toBe(1);
	});

	test.each([true, false])(
		'recovers household-only data with damaged profile attribution (cached: %s)',
		async (withCachedAttribution) => {
			const source = await openDatabase();
			const { profileId, recipe } = await seedContent(source);
			await source.recipes.delete(recipe.id);
			await source.profiles.update(profileId, { displayName: '' });
			if (withCachedAttribution) {
				await source.userAttributions.put({
					workosUserId: userId,
					displayName: 'Recovered Alice',
					profilePictureUrl: null
				});
			}
			await expect(source.userFoodPreferences.count()).resolves.toBe(0);
			await expect(source.userUnitDisplayPreferences.count()).resolves.toBe(0);
			const recovery = await exportRecoveryArchives(source);
			expect(recovery.skipped).toEqual({});
			expect(recovery.repaired).toEqual({ profiles: 1 });
			expect(recovery.archives.map((row) => [row.workosUserId, row.displayName])).toEqual([
				[userId, withCachedAttribution ? 'Recovered Alice' : userId]
			]);
			const archive = await decodePortableArchive(recovery.archives[0]!.blob);
			expect(archive.recipes.recipes).toEqual([]);
			expect(archive.meals.meals).toHaveLength(1);
			expect(archive.checkIns.checkIns).toHaveLength(1);
			const encoded = JSON.stringify(archive);
			expect(encoded).not.toContain('secret-');
			expect(encoded).not.toContain('pinSalt');
			expect(encoded).not.toContain('pinVerifier');
			expect(encoded).not.toContain('alice@example.test');
			expect(encoded).not.toContain('email');
			const target = await restoreFresh(archive);
			await expect(target.recipes.count()).resolves.toBe(0);
			await expect(target.meals.count()).resolves.toBe(1);
			await expect(target.mealCheckIns.toArray()).resolves.toEqual([
				expect.objectContaining({ reporterUserId: userId, verdict: 'repeat' })
			]);
			await expect(source.profiles.get(profileId)).resolves.toMatchObject({
				displayName: '',
				pinVerifier: 'secret-verifier'
			});
		}
	);

	test.each([null, undefined])(
		'keeps the startup skipped count when a damaged profile has user ID %s',
		async (workosUserId) => {
			const source = await openDatabase();
			await source.table('profiles').put({
				profileId: uuidv7(),
				...(workosUserId === undefined ? {} : { workosUserId }),
				pinSalt: 'secret-salt',
				pinVerifier: 'secret-verifier'
			});
			await source.table('recipes').bulkPut([
				{
					...metadata,
					id: uuidv7(),
					ownerUserId: userId,
					purgedAt: at,
					retainUntil: '2027-08-21T10:00:00.000Z',
					purgeReason: 'permanent_delete',
					searchTokens: []
				},
				{ id: uuidv7(), title: 42 }
			]);
			const recovery = await exportRecoveryArchives(source);
			expect(recovery.skipped).toEqual({ profiles: 1, recipes: 1 });
			expect(recovery.repaired).toEqual({});
			expect(recovery.archives.map((row) => row.workosUserId)).toEqual([userId]);
			const archive = await decodePortableArchive(recovery.archives[0]!.blob);
			expect(JSON.stringify(archive)).not.toContain('secret-');
			const target = await restoreFresh(archive);
			await expect(target.recipes.count()).resolves.toBe(0);
		}
	);

	test('orders readable custom unit dependencies for a different importing user', async () => {
		const source = await openDatabase();
		await seedProfile(source);
		// The child sorts first, so the importer has to put its base unit in front.
		const [childId, baseId] = [uuidv7(), uuidv7()].toSorted() as [string, string];
		await source.units.bulkPut([
			{ ...unit(childId, baseId), toBaseFactor: 2 },
			unit(baseId, baseId)
		]);
		const recovery = await exportRecoveryArchives(source);
		expect(recovery.skipped).toEqual({});
		expect(recovery.repaired).toEqual({});
		const archive = await decodePortableArchive(recovery.archives[0]!.blob);
		const target = await restoreFresh(archive, 'user_bob');
		const units = await target.units.where('submittedByUserId').equals('user_bob').toArray();
		const base = units.find((row) => row.toBaseFactor === 1);
		expect(units).toHaveLength(2);
		expect(base?.id).not.toBe(baseId);
		expect(base?.baseUnitId).toBe(base?.id);
		expect(units.find((row) => row.toBaseFactor === 2)?.baseUnitId).toBe(base?.id);
	});

	test('keeps a household member’s food in review, and counts shared repairs once', async () => {
		const source = await openDatabase();
		const { recipe, meal } = await seedContent(source);
		const otherId = 'user_bob';
		await seedProfile(source, otherId);
		const membership = (await source.memberships.toArray())[0]!;
		await source.memberships.put({ ...membership, membershipId: uuidv7(), workosUserId: otherId });
		const foodId = uuidv7();
		await source.foods.put(food(foodId, otherId));
		const ingredients = recipe.ingredients.map((row) => ({ ...row, foodId }));
		await source.recipes.update(recipe.id, { ingredients });
		await source.meals.update(meal.id, {
			ingredients: ingredients.map((row) => ({ ...row, foodId: 'missing-for-everyone' }))
		});
		await source.units.put(unit(uuidv7(), 'missing-for-everyone'));
		const recovery = await exportRecoveryArchives(source);
		expect(recovery.skipped).toEqual({ units: 1 });
		expect(recovery.repaired).toEqual({ meals: 1 });
		expect(recovery.archives).toHaveLength(2);
		for (const exported of recovery.archives) {
			const archive = await decodePortableArchive(exported.blob);
			expect(archive.taxonomy.foods.map(({ id }) => id)).toEqual([foodId]);
			const target = await restoreFresh(archive, exported.workosUserId);
			// The importer can only sync a row that is their own, so another member's comes in as theirs.
			const inReview = await target.foods.filter(({ status }) => status === 'in_review').toArray();
			expect(inReview).toMatchObject([{ submittedByUserId: exported.workosUserId }]);
			const [imported] = inReview;
			const restored = (await target.recipes.toArray())[0]?.ingredients as { foodId: string }[];
			if (exported.workosUserId === userId) expect(restored[0]?.foodId).toBe(imported?.id);
		}
	});
});
