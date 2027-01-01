import 'fake-indexeddb/auto';

import { BlobWriter, TextReader, ZipWriter, configure } from '@zip.js/zip.js';
import Dexie from 'dexie';
import { Schema } from 'effect';
import { uuidv7 } from 'uuidv7';
import { afterEach, describe, expect, test, vi } from 'vitest';

import { openMaalDatabase, type MaalDatabase } from '$lib/client/local/database.js';
import {
	deleteLocalHousehold,
	detachHouseholdSnapshot,
	forkDetachedHouseholdSnapshot,
	listHouseholdsForProfile
} from '$lib/client/local/households.js';
import { removeProfileFromDevice } from '$lib/client/local/profiles.js';
import { exportDecodableRecoveryData } from '$lib/client/local/recovery.js';
import { exportRecoveryArchives } from '$lib/client/local/recovery-export.js';
import {
	bulkResolutions,
	collectPortableArchive,
	commitPortableImport,
	createPortableArchiveBlob,
	decodePortableArchive,
	exportPortableArchive,
	planPortableImport,
	type PortableImportPlan
} from '$lib/client/portability/index.js';
import { applyUserPullPage } from '$lib/client/sync/apply.js';
import { CURRENT_PROTOCOL_VERSION } from '$lib/domain/contracts/versions.js';
import { UserFoodPreferenceSchema } from '$lib/domain/taxonomy/schema.js';
import {
	listHouseholdMeals,
	planRecipeAsMeal,
	saveMealCheckIn,
	updateMealHeader,
	type MealCommandContext
} from '$lib/client/meals/index.js';
import {
	commitImportedRecipeCandidate,
	type RecipeCommandContext
} from '$lib/client/recipes/index.js';
import { subscribeLocalSyncRequests } from '$lib/client/sync/index.js';
import type { PortableArchive } from '$lib/domain/portability/schema.js';
import { MEAL_CONFLICT_GROUPS } from '$lib/domain/meals/schema.js';
import {
	RECIPE_CONFLICT_GROUPS,
	RecipeImportedCandidateSchema,
	type RecipeImportedCandidate
} from '$lib/domain/recipes/schema.js';

import { signIn } from '../fixtures/local-member.js';

configure({ useWebWorkers: false });

const databases: MaalDatabase[] = [];
const at = (hour: number): `${string}Z` => `2026-08-21T${String(hour).padStart(2, '0')}:00:00.000Z`;
const deviceId = uuidv7();
const tomatoFoodId = uuidv7();

const inReview = (submittedByUserId = 'user_alice') =>
	({
		status: 'in_review',
		source: 'community',
		submittedByUserId,
		householdId: null,
		correctsId: null,
		schemaVersion: 1,
		revision: 1,
		createdAt: at(10),
		updatedAt: at(10),
		deletedAt: null,
		conflictClocks: {}
	}) as const;
const submittedFood = (id: string, submittedByUserId?: string) => ({
	...inReview(submittedByUserId),
	id,
	defaultMeasureUnitId: null as string | null,
	defaultMeasureBaseUnitId: null as string | null,
	mergedIntoId: null
});

const openDatabase = async (): Promise<MaalDatabase> => {
	const database = await openMaalDatabase(`portability-${crypto.randomUUID()}`);
	databases.push(database);
	return database;
};

afterEach(async () => {
	for (const database of databases) {
		const name = database.name;
		database.close();
		await Dexie.delete(name);
	}
	databases.length = 0;
});

const seedIdentity = async (
	database: MaalDatabase,
	options: { withHousehold: boolean; workosUserId?: string } = { withHousehold: true }
): Promise<{ profileId: string; workosUserId: string; householdId: string }> => {
	const profileId = uuidv7();
	const workosUserId = options.workosUserId ?? 'user_alice';
	const householdId = 'org_family';
	await database.profiles.put({
		profileId,
		workosUserId,
		displayName: 'Alice',
		email: 'alice@example.test',
		profilePictureUrl: 'https://images.example/alice.jpg',
		locale: 'en-US',
		timezone: 'Europe/Amsterdam',
		pinSalt: 'never-export-this-salt',
		pinVerifier: 'never-export-this-verifier',
		lockPolicy: 'pin',
		lastUsedAt: at(9),
		authState: 'authenticated'
	});
	await database.uiState.put({ key: 'activeProfileId', value: profileId });
	await signIn(database, workosUserId.replace('user_', 'slot-'), workosUserId);
	if (options.withHousehold) {
		await database.households.put({
			householdId,
			name: 'Family kitchen',
			locale: 'en-US',
			timezone: 'Europe/Amsterdam',
			weekStartsOn: 1,
			defaultPlannedYield: 4,
			preferredDinnerTime: '18:00',
			stalenessThresholdMinutes: 180,
			createdByUserId: workosUserId,
			deletionState: 'active',
			localOnly: false,
			schemaVersion: 1,
			revision: 1,
			createdAt: at(8),
			updatedAt: at(8),
			deletedAt: null,
			conflictClocks: {}
		});
		await database.memberships.put({
			membershipId: `membership_${profileId}`,
			householdId,
			workosUserId,
			roleSlug: 'admin',
			permissions: [
				'households:write',
				'recipes:read',
				'recipes:write',
				'meals:read',
				'meals:write'
			],
			status: 'active',
			directoryManaged: false,
			workosCreatedAt: at(8),
			lastVerifiedAt: at(8),
			updatedAt: at(8),
			detachedAt: null,
			denialCode: null,
			source: 'workos'
		});
		await database.householdAppliances.put({
			id: uuidv7(),
			householdId,
			appliance: 'stovetop',
			available: true,
			notes: 'Induction',
			schemaVersion: 1,
			revision: 1,
			createdAt: at(8),
			updatedAt: at(8),
			deletedAt: null,
			conflictClocks: {}
		});
	}
	return { profileId, workosUserId, householdId };
};

const candidate = (title = 'Sunday soup'): RecipeImportedCandidate => {
	const instructionId = uuidv7();
	return Schema.decodeUnknownSync(RecipeImportedCandidateSchema)({
		savedFromHouseholdId: 'org_family',
		title,
		description: 'A complete local snapshot.',
		imageUrl: 'https://images.example/soup.jpg',
		prepTimeMinutes: 10,
		cookTimeMinutes: 30,
		totalTimeMinutes: 40,
		yield: 4,
		sourceYieldText: 'Serves four',
		sourceClaimedMinutes: 40,
		sourceDatePublished: null,
		sourceDateModified: null,
		sourceLanguage: 'en',
		sourceUrl: 'https://example.test/soup',
		sourceSiteName: 'Example',
		sourceAuthorName: null,
		sourcePublisherName: null,
		sourceIsBasedOnUrl: null,
		sourceImportedAt: at(9),
		sourceHtmlHash: null,
		sourceRatingValue: null,
		sourceRatingCount: null,
		sourceReviewCount: null,
		parseConfidence: 0.9,
		ingredientConfidence: 0.9,
		instructionConfidence: 0.9,
		nutritionConfidence: null,
		userNotes: null,
		ingredients: [
			{
				id: uuidv7(),
				lineIndex: 0,
				originalText: '1–2 cups water',
				sourceAmountText: '1–2',
				sourceUnitLabel: 'cup',
				sourceFoodLabel: 'water',
				foodId: null,
				quantity: 1,
				quantityMax: 2,
				unitId: 'cups',
				baseUnitId: 'milliliters',
				optional: false,
				confidence: 0.9,
				createdAt: at(9)
			}
		],
		instructions: [
			{
				id: instructionId,
				stepIndex: 0,
				sectionName: null,
				text: 'Simmer gently.',
				durationMinutes: null,
				confidence: 0.9,
				createdAt: at(9),
				updatedAt: at(9)
			}
		],
		instructionEvents: [
			{
				id: uuidv7(),
				recipeInstructionId: instructionId,
				kind: 'action',
				appliance: null,
				sourceText: 'Simmer',
				value: null,
				unitId: null,
				baseValue: null,
				baseUnitId: null,
				confidence: 0.9,
				createdAt: at(9)
			}
		],
		applianceRequirements: [],
		classifications: [],
		media: [],
		nutritionFacts: []
	});
};

const seedContent = async (database: MaalDatabase, recipeId = uuidv7()) => {
	const identity = await seedIdentity(database);
	const recipeContext: RecipeCommandContext = {
		authSlotId: 'slot-alice',
		ownerUserId: identity.workosUserId,
		originDeviceId: deviceId,
		occurredAt: at(10)
	};
	const recipe = await commitImportedRecipeCandidate(
		database,
		recipeContext,
		candidate(),
		recipeId
	);
	const mealContext: MealCommandContext = {
		authSlotId: 'slot-alice',
		householdId: identity.householdId,
		reporterUserId: identity.workosUserId,
		originDeviceId: deviceId,
		occurredAt: at(11)
	};
	const planned = await planRecipeAsMeal(database, mealContext, recipe.id, { date: '2026-08-22' });
	// Its first edit makes it a meal copy, with content of its own to remap and restore.
	const meal = await updateMealHeader(database, mealContext, planned.id, {
		title: planned.title,
		description: planned.description,
		cookTimeMinutes: planned.cookTimeMinutes
	});
	await saveMealCheckIn(database, { ...mealContext, occurredAt: at(12) }, meal.id, {
		status: 'cooked',
		verdict: 'repeat',
		cookTimeMinutes: 32,
		reason: 'Easy enough.'
	});
	await database.userFoodPreferences.put({
		id: uuidv7(),
		workosUserId: identity.workosUserId,
		foodId: tomatoFoodId,
		preference: 'like',
		schemaVersion: 1,
		revision: 1,
		createdAt: at(10),
		updatedAt: at(10),
		deletedAt: null,
		conflictClocks: {}
	});
	await database.foods.put(submittedFood(tomatoFoodId, identity.workosUserId));
	// A name in production stays out of the archive, so an import names the food from this device.
	await database.foodAliases.put({
		...inReview(),
		status: 'in_production',
		source: 'ai',
		submittedByUserId: null,
		id: 'food_alias_tomato_en',
		foodId: tomatoFoodId,
		alias: 'Tomato',
		pluralAlias: 'Tomatoes',
		locale: 'en-US',
		sourceDomain: null,
		defaultForLocale: true,
		defaultMeasureUnitId: null,
		defaultMeasureBaseUnitId: null
	});
	return { ...identity, recipe, meal };
};

const forkPlan = (
	plan: PortableImportPlan,
	writes: PortableImportPlan['writes']
): PortableImportPlan => ({
	...plan,
	writes
});

describe('portable archives', () => {
	test('round-trips the visible graph without secrets and restores inaccessible households as local forks', async () => {
		const source = await openDatabase();
		const seeded = await seedContent(source);
		await source.authSlots.put({
			authSlotId: uuidv7(),
			profileId: seeded.profileId,
			workosUserId: seeded.workosUserId,
			sessionState: 'authenticated',
			lastRefreshedAt: at(12),
			lastVerifiedAt: at(12),
			nextRetryAt: null,
			retryCount: 0
		});

		const blob = await exportPortableArchive(source, seeded.profileId, { createdAt: at(13) });
		const archive = await decodePortableArchive(blob);
		const encoded = JSON.stringify(archive);
		expect(encoded).not.toContain('conflictClocks');
		expect(encoded).not.toContain('pinVerifier');
		expect(encoded).not.toContain('never-export-this');
		expect(encoded).not.toContain('authSlotId');
		expect(archive.users.users[0]).toEqual({
			workosUserId: 'user_alice',
			displayName: 'Alice',
			profilePictureUrl: 'https://images.example/alice.jpg'
		});

		const target = await openDatabase();
		const targetIdentity = await seedIdentity(target, { withHousehold: false });
		const plan = await planPortableImport(target, archive, targetIdentity.profileId);
		expect(plan.unresolvedCollisionIds).toEqual([]);
		expect(plan.warnings).toHaveLength(1);
		await commitPortableImport(target, plan);

		const restoredHousehold = await target.households.toCollection().first();
		expect(restoredHousehold).toMatchObject({ localOnly: true, createdByUserId: 'user_alice' });
		await expect(target.profiles.count()).resolves.toBe(1);
		await expect(target.userAttributions.get('user_alice')).resolves.toMatchObject({
			displayName: 'Alice'
		});
		const restoredRecipe = await target.recipes.toCollection().first();
		const restoredMeal = await target.meals.toCollection().first();
		const restoredCheckIn = await target.mealCheckIns.toCollection().first();
		expect(restoredRecipe?.ownerUserId).toBe('user_alice');
		expect(restoredMeal?.householdId).toBe(restoredHousehold?.householdId);
		expect(restoredMeal?.id).not.toBe(seeded.meal.id);
		expect(restoredCheckIn?.mealId).toBe(restoredMeal?.id);
		expect(Object.keys(restoredRecipe?.conflictClocks ?? {}).toSorted()).toEqual(
			[...RECIPE_CONFLICT_GROUPS].toSorted()
		);
		expect(Object.keys(restoredMeal?.conflictClocks ?? {}).toSorted()).toEqual(
			[...MEAL_CONFLICT_GROUPS].toSorted()
		);
		const instructions = restoredMeal?.instructions as { id: string }[];
		const events = restoredMeal?.instructionEvents as { mealInstructionId: string }[];
		expect(events[0]?.mealInstructionId).toBe(instructions[0]?.id);
	});

	test('exports everything readable and counts what it left out for this person', async () => {
		const database = await openDatabase();
		const { profileId, recipe, meal } = await seedContent(database);
		const damagedId = uuidv7();
		const stored = (await database.recipes.get(recipe.id))!;
		await database.recipes.bulkPut([
			{ ...stored, id: damagedId, title: 42 },
			{ ...stored, id: uuidv7(), ownerUserId: 'user_bob', title: 42 }
		]);
		await database.mealCheckIns.where('mealId').equals(meal.id).modify({ verdict: 'delicious' });
		const onLeftOut = vi.fn();

		const archive = await decodePortableArchive(
			await exportPortableArchive(database, profileId, { onLeftOut })
		);

		expect(archive.recipes.recipes.map(({ id }) => id)).toEqual([recipe.id]);
		expect(archive.meals.meals.map(({ id }) => id)).toEqual([meal.id]);
		expect(archive.checkIns.checkIns).toEqual([]);
		// The damaged recipe and check-in; the other person's recipe was never theirs to export.
		expect(onLeftOut).toHaveBeenCalledExactlyOnceWith(2);
		expect((await database.recipes.get(damagedId))?.title).toBe(42);
	});

	test('a partial archive restores, and never holds a guessed version of a meal', async () => {
		const database = await openDatabase();
		const { profileId, workosUserId, householdId, recipe } = await seedContent(database);
		const context: MealCommandContext = {
			authSlotId: 'slot-alice',
			householdId,
			reporterUserId: workosUserId,
			originDeviceId: deviceId,
			occurredAt: at(12)
		};
		const plan = () => planRecipeAsMeal(database, context, recipe.id, { date: '2026-08-23' });
		const own = await plan();
		const { checkIn } = await saveMealCheckIn(database, context, own.id, {
			status: 'cooked',
			verdict: 'repeat'
		});
		// Bob pinned a version that is damaged here; Alice's earlier pin still decides the meal.
		const version = (await database.recipeVersions.get(checkIn.recipeVersionId!))!;
		const damagedVersionId = uuidv7();
		await database.recipeVersions.put({ ...version, id: damagedVersionId, effectiveAt: 'soon' });
		await database.mealCheckIns.put({
			...checkIn,
			id: uuidv7(),
			reporterUserId: 'user_bob',
			createdAt: at(13),
			recipeVersionId: damagedVersionId
		});
		// A meal of Bob's recipe goes out as a copy, but a damaged version may be the one it shows.
		const bobsRecipeId = uuidv7();
		await database.recipeVersions.bulkPut([
			{ ...version, id: uuidv7(), recipeId: bobsRecipeId, ownerUserId: 'user_bob' },
			{ ...version, id: uuidv7(), recipeId: bobsRecipeId, ownerUserId: 'user_bob', recipe: 42 }
		]);
		const bobs = await plan();
		await database.meals.update(bobs.id, { sourceRecipeId: bobsRecipeId });

		const archive = await decodePortableArchive(await exportPortableArchive(database, profileId));
		const mealIds = archive.meals.meals.map(({ id }) => id);
		expect(mealIds).toContain(own.id);
		expect(mealIds).not.toContain(bobs.id);

		const target = await openDatabase();
		const { profileId: targetId } = await seedIdentity(target, { withHousehold: false });
		await commitPortableImport(target, await planPortableImport(target, archive, targetId));
		expect(await target.mealCheckIns.count()).toBe(archive.checkIns.checkIns.length);
	});

	test('leaves shipped units out of archives, and never lets one replace them', async () => {
		const source = await openDatabase();
		const sourceIdentity = await seedIdentity(source, { withHousehold: false });
		const exported = await decodePortableArchive(
			await exportPortableArchive(source, sourceIdentity.profileId, { createdAt: at(13) })
		);
		expect(exported.taxonomy.units).toEqual([]);
		const archive: PortableArchive = {
			...exported,
			taxonomy: {
				...exported.taxonomy,
				units: [
					{ ...inReview(), id: 'grams', baseUnitId: 'grams', toBaseFactor: 999, toBaseOffset: 0 }
				]
			}
		};

		const target = await openDatabase();
		const targetIdentity = await seedIdentity(target, { withHousehold: false });
		const preview = await planPortableImport(target, archive, targetIdentity.profileId);
		const replaceAll = Object.fromEntries(
			preview.collisions.map(({ collisionId }) => [collisionId, 'replace' as const])
		);
		const plan = await planPortableImport(target, archive, targetIdentity.profileId, replaceAll);
		await commitPortableImport(target, plan);

		expect(plan.writes.get('units') ?? []).toEqual([]);
		await expect(target.units.get('grams')).resolves.toMatchObject({ toBaseFactor: 1 });
	});

	test('restores a site’s own unit name and two weights for the same measure', async () => {
		const source = await openDatabase();
		const { profileId } = await seedIdentity(source, { withHousehold: false });
		const food = submittedFood(uuidv7());
		await source.foods.put(food);
		await source.unitAliases.put({
			...inReview(),
			id: uuidv7(),
			unitId: 'grams',
			baseUnitId: 'grams',
			alias: 'g',
			pluralAlias: null,
			locale: 'en-US',
			sourceDomain: 'recipes.example',
			defaultForLocale: false
		});
		for (const grams of [110, 125]) {
			await source.foodWeights.put({
				...inReview(),
				id: uuidv7(),
				foodId: food.id,
				unitId: 'cups',
				grams
			});
		}
		const archive = await decodePortableArchive(
			await exportPortableArchive(source, profileId, { createdAt: at(13) })
		);

		const target = await openDatabase();
		const targetIdentity = await seedIdentity(target, { withHousehold: false });
		await commitPortableImport(
			target,
			await planPortableImport(target, archive, targetIdentity.profileId)
		);

		await expect(
			target.unitAliases.filter((row) => row.sourceDomain === 'recipes.example').count()
		).resolves.toBe(1);
		const weights = await target.foodWeights.filter((row) => row.status === 'in_review').toArray();
		expect(weights.map(({ grams }) => grams).toSorted()).toEqual([110, 125]);
	});

	const scoop = (id: string, submittedByUserId: string, pluralAlias: string) => ({
		...inReview(submittedByUserId),
		id,
		unitId: 'grams',
		baseUnitId: 'grams',
		alias: 'scoop',
		pluralAlias,
		locale: 'en-US',
		sourceDomain: null,
		defaultForLocale: false
	});

	test('someone removed from a household and its members leave each other’s new names out', async () => {
		const database = await openDatabase();
		const alice = await seedIdentity(database);
		const bob = await seedIdentity(database, { withHousehold: false, workosUserId: 'user_bob' });
		const membership = (await database.memberships.toCollection().first())!;
		await database.memberships.put({
			...membership,
			membershipId: 'bob',
			workosUserId: 'user_bob'
		});
		const names = [
			scoop(uuidv7(), 'user_alice', 'Alice’s scoops'),
			{ ...scoop(uuidv7(), 'user_bob', 'Bob’s scoops'), alias: 'dollop' }
		];
		await database.unitAliases.bulkPut(names);
		const exported = async (profileId: string) =>
			(
				await decodePortableArchive(
					await exportPortableArchive(database, profileId, { createdAt: at(13) })
				)
			).taxonomy.unitAliases
				.map(({ alias }) => alias)
				.toSorted();
		expect(await exported(alice.profileId)).toEqual(['dollop', 'scoop']);

		await database.memberships.update('bob', { status: 'detached' });

		expect(await exported(alice.profileId)).toEqual(['scoop']);
		expect(await exported(bob.profileId)).toEqual(['dollop']);
	});

	/** A food `householdId` keeps to itself, and its name. */
	const keptFood = (householdId: string, name: string) => {
		const owned = { ...inReview(), submittedByUserId: null, householdId };
		const food = { ...submittedFood(uuidv7()), ...owned };
		const alias = {
			...owned,
			id: uuidv7(),
			foodId: food.id,
			alias: name,
			pluralAlias: null,
			locale: 'en-US',
			sourceDomain: null,
			defaultForLocale: true,
			defaultMeasureUnitId: null,
			defaultMeasureBaseUnitId: null
		};
		return { food, alias };
	};

	test('a backup opens again when its foods were saved before households could keep one', async () => {
		const database = await openDatabase();
		const { profileId } = await seedContent(database);
		await database.foods.toCollection().modify((food) => {
			delete (food as { householdId?: unknown }).householdId;
		});

		const { taxonomy } = await decodePortableArchive(
			await exportPortableArchive(database, profileId, { createdAt: at(13) })
		);

		expect(taxonomy.foods).toMatchObject([{ id: tomatoFoodId, householdId: null }]);
	});

	test('a food one household keeps is in its members’ backups, and in nobody else’s', async () => {
		const database = await openDatabase();
		const alice = await seedContent(database);
		const bob = await seedIdentity(database, { withHousehold: false, workosUserId: 'user_bob' });
		const household = (await database.households.get(alice.householdId))!;
		const membership = (await database.memberships.toCollection().first())!;
		await database.households.put({ ...household, householdId: 'org_studio', name: 'Studio' });
		await database.memberships.bulkPut([
			{ ...membership, membershipId: 'alice studio', householdId: 'org_studio' },
			{
				...membership,
				membershipId: 'bob studio',
				householdId: 'org_studio',
				workosUserId: 'user_bob'
			}
		]);
		const { food, alias } = keptFood(alice.householdId, 'Oma’s secret sambal');
		await database.foods.put(food);
		await database.foodAliases.put(alias);
		// Alice plans a recipe with it at home, and in the household she shares with Bob.
		const meal = (await database.meals.get(alice.meal.id))!;
		const ingredients = alice.meal.ingredients.map((line) => ({ ...line, foodId: food.id }));
		await database.meals.bulkPut([
			{ ...meal, ingredients },
			{ ...meal, id: uuidv7(), householdId: 'org_studio', ingredients }
		]);
		const backup = async (profileId: string) =>
			decodePortableArchive(
				await exportPortableArchive(database, profileId, { createdAt: at(13) })
			);

		const bobs = await backup(bob.profileId);
		expect(bobs.meals.meals).toMatchObject([
			{ ingredients: [{ originalText: '1–2 cups water', foodId: null }] }
		]);
		expect(JSON.stringify(bobs)).not.toContain(food.id);
		expect(JSON.stringify(bobs)).not.toContain('sambal');

		// Alice restores hers on a new device, where her home comes back as a local household.
		const restored = await openDatabase();
		const importer = await seedIdentity(restored, { withHousehold: false });
		await commitPortableImport(
			restored,
			await planPortableImport(restored, await backup(alice.profileId), importer.profileId)
		);
		const home = await restored.households.filter(({ name }) => name === 'Family kitchen').first();
		const foods = await restored.foods.filter(({ householdId }) => householdId !== null).toArray();
		expect(foods).toMatchObject([{ householdId: home!.householdId, submittedByUserId: null }]);
		await expect(
			restored.meals.where('householdId').equals(home!.householdId).first()
		).resolves.toMatchObject({ ingredients: [{ foodId: foods[0]!.id }] });
	});

	test('a restored household keeps its own name when the importer shares the same one', async () => {
		const database = await openDatabase();
		const { profileId, householdId } = await seedContent(database);
		const name = scoop(uuidv7(), 'user_alice', 'scoops');
		await database.unitAliases.put({ ...name, submittedByUserId: null, householdId });
		const archive = await decodePortableArchive(
			await exportPortableArchive(database, profileId, { createdAt: at(13) })
		);
		const restored = await openDatabase();
		const importer = await seedIdentity(restored, { withHousehold: false });
		await restored.unitAliases.put(name);

		await commitPortableImport(
			restored,
			await planPortableImport(restored, archive, importer.profileId)
		);

		const home = (await restored.households.toArray())[0]!;
		await expect(
			restored.unitAliases.filter((row) => row.householdId === home.householdId).toArray()
		).resolves.toMatchObject([{ alias: 'scoop', submittedByUserId: null }]);
	});

	test('someone who left keeps the household’s foods their meals use, and gets no new ones', async () => {
		const database = await openDatabase();
		const alice = await seedContent(database);
		const membership = (await database.memberships.toCollection().first())!;
		await database.memberships.bulkPut([
			{ ...membership, status: 'detached', detachedAt: at(12) },
			// Bob still uses this device, and still is a member.
			{ ...membership, membershipId: 'bob', workosUserId: 'user_bob' }
		]);
		const used = keptFood(alice.householdId, 'Sambal');
		const later = keptFood(alice.householdId, 'Added after Alice left');
		await database.foods.bulkPut([used.food, later.food]);
		await database.foodAliases.bulkPut([used.alias, later.alias]);
		await database.meals.update(alice.meal.id, {
			ingredients: alice.meal.ingredients.map((line) => ({ ...line, foodId: used.food.id }))
		});

		const { taxonomy } = await decodePortableArchive(
			await exportPortableArchive(database, alice.profileId, { createdAt: at(13) })
		);

		expect(taxonomy.foodAliases.filter(({ householdId }) => householdId !== null)).toMatchObject([
			{ alias: 'Sambal' }
		]);
		expect(JSON.stringify(taxonomy)).not.toContain(later.food.id);
	});

	test('restoring after you were removed brings back the name you had, not its later edit', async () => {
		const database = await openDatabase();
		await seedIdentity(database);
		const bob = await seedIdentity(database, { withHousehold: false, workosUserId: 'user_bob' });
		const membership = (await database.memberships.toCollection().first())!;
		await database.memberships.put({
			...membership,
			membershipId: 'bob',
			workosUserId: 'user_bob'
		});
		const alices = scoop(uuidv7(), 'user_alice', 'scoops');
		await database.unitAliases.put(alices);
		await database.userUnitDisplayPreferences.put({
			id: uuidv7(),
			workosUserId: 'user_bob',
			baseUnitId: 'grams',
			locale: 'en-US',
			preferredUnitId: 'grams',
			preferredUnitAliasId: alices.id,
			schemaVersion: 1,
			revision: 1,
			createdAt: at(10),
			updatedAt: at(10),
			deletedAt: null,
			conflictClocks: {}
		});
		const archive = await decodePortableArchive(
			await exportPortableArchive(database, bob.profileId, { createdAt: at(13) })
		);
		await database.userUnitDisplayPreferences.clear();
		await database.memberships.update('bob', { status: 'detached' });
		await database.unitAliases.update(alices.id, { pluralAlias: 'private plural' });

		await commitPortableImport(
			database,
			await planPortableImport(database, archive, bob.profileId)
		);

		const { taxonomy } = await decodePortableArchive(
			await exportPortableArchive(database, bob.profileId, { createdAt: at(14) })
		);
		expect(taxonomy.unitAliases).toMatchObject([
			{ submittedByUserId: 'user_bob', alias: 'scoop', pluralAlias: 'scoops' }
		]);
		await expect(database.unitAliases.get(alices.id)).resolves.toMatchObject({
			submittedByUserId: 'user_alice',
			pluralAlias: 'private plural'
		});
	});

	test('the copy someone keeps has the foods the household kept, and leaves the household its own', async () => {
		const database = await openDatabase();
		const alice = await seedContent(database);
		const bob = await seedIdentity(database, { withHousehold: false, workosUserId: 'user_bob' });
		const membership = (await database.memberships.toCollection().first())!;
		await database.memberships.put({
			...membership,
			membershipId: 'bob',
			workosUserId: 'user_bob'
		});
		const used = keptFood(alice.householdId, 'Sambal');
		const unused = keptFood(alice.householdId, 'Not in a meal yet');
		// Alice also planned a food that her studio keeps to itself.
		const studio = keptFood('org_studio', 'Studio sauce');
		const kept = [used, unused, studio];
		await database.foods.bulkPut(kept.map(({ food }) => food));
		await database.foodAliases.bulkPut(kept.map(({ alias }) => alias));
		const [line] = alice.meal.ingredients;
		await database.meals.update(alice.meal.id, {
			ingredients: [
				{ ...line, foodId: used.food.id },
				{ ...line, id: uuidv7(), lineIndex: 1, foodId: studio.food.id }
			]
		});
		const names = async (householdId: string) =>
			(await database.foodAliases.filter((row) => row.householdId === householdId).toArray())
				.map(({ alias }) => alias)
				.toSorted();

		await detachHouseholdSnapshot(database, {
			profileId: bob.profileId,
			householdId: alice.householdId,
			denialCode: 'workos_membership_missing',
			detachedAt: at(13)
		});

		const copyId = (await database.memberships.get('bob'))!.householdId;
		expect(copyId).not.toBe(alice.householdId);
		expect(await names(copyId)).toEqual(['Sambal']);
		const fork = await forkDetachedHouseholdSnapshot(database, {
			profileId: bob.profileId,
			householdId: copyId
		});
		expect(await names(fork.householdId)).toEqual(['Sambal']);

		await deleteLocalHousehold(database, { profileId: bob.profileId, householdId: copyId });
		expect(await names(copyId)).toEqual([]);
		expect(await names(alice.householdId)).toEqual(['Not in a meal yet', 'Sambal']);
		expect(await names('org_studio')).toEqual(['Studio sauce']);
	});

	test('someone removed on a shared device keeps the household as it was, and nothing newer', async () => {
		const database = await openDatabase();
		const alice = await seedContent(database);
		const { householdId } = alice;
		const bob = await seedIdentity(database, { withHousehold: false, workosUserId: 'user_bob' });
		await database.memberships.put({
			...(await database.memberships.toCollection().first())!,
			membershipId: 'bob',
			workosUserId: 'user_bob'
		});
		await database.uiState.put({ key: `activeHouseholdId:${bob.profileId}`, value: householdId });
		const context: MealCommandContext = {
			authSlotId: 'slot-alice',
			householdId,
			reporterUserId: 'user_alice',
			originDeviceId: deviceId,
			occurredAt: at(12)
		};
		await planRecipeAsMeal(database, context, alice.recipe.id, { date: '2099-01-01' });
		// The household shows grams under Alice's name, and a food of hers under Bob's name.
		const grams = scoop(uuidv7(), 'user_alice', 'scoops');
		const food = submittedFood(uuidv7(), 'user_alice');
		const foodName = {
			...inReview('user_bob'),
			id: uuidv7(),
			foodId: food.id,
			alias: 'Bob’s mix',
			pluralAlias: null,
			locale: 'en-US',
			sourceDomain: null,
			defaultForLocale: false,
			defaultMeasureUnitId: null,
			defaultMeasureBaseUnitId: null
		};
		await database.unitAliases.put(grams);
		await database.foods.put(food);
		await database.foodAliases.bulkPut([
			foodName,
			{ ...foodName, ...inReview('user_alice'), id: uuidv7(), alias: 'Alice’s mix' }
		]);
		const row = {
			householdId,
			locale: 'en-US',
			schemaVersion: 1,
			revision: 1,
			createdAt: at(10),
			updatedAt: at(10),
			deletedAt: null,
			conflictClocks: {}
		} as const;
		await database.householdUnitDisplayPreferences.put({
			...row,
			id: uuidv7(),
			baseUnitId: 'grams',
			preferredUnitId: 'grams',
			preferredUnitAliasId: grams.id
		});
		await database.householdFoodDisplayPreferences.put({
			...row,
			id: uuidv7(),
			foodId: food.id,
			preferredFoodAliasId: foodName.id,
			preferredMeasureUnitId: null,
			preferredMeasureBaseUnitId: null
		});
		const liveMealIds = (await database.meals.toArray()).map(({ id }) => id);
		const outbox = await database.outbox.toArray();
		const remove = () =>
			detachHouseholdSnapshot(database, {
				profileId: bob.profileId,
				householdId,
				denialCode: 'workos_membership_missing',
				detachedAt: at(13)
			});
		const backup = async () =>
			decodePortableArchive(
				await exportPortableArchive(database, bob.profileId, { createdAt: at(14) })
			);

		await remove();
		const removed = await backup();
		expect(removed.households.households).toMatchObject([
			{ name: 'Family kitchen', localOnly: true }
		]);
		expect(removed.households.appliances).toMatchObject([{ notes: 'Induction' }]);
		expect(removed.meals.meals.map((meal) => 'title' in meal && meal.title)).toEqual([
			'Sunday soup',
			'Sunday soup'
		]);
		expect(removed.checkIns.checkIns).toMatchObject([{ reason: 'Easy enough.' }]);
		expect(removed.taxonomy.unitAliases).toMatchObject([{ pluralAlias: 'scoops' }]);
		expect(removed.taxonomy.foodAliases.map(({ alias }) => alias).toSorted()).toEqual([
			'Alice’s mix',
			'Bob’s mix'
		]);

		// Alice changes everything the household has. Recipe versions decide what a planned meal shows.
		await database.households.update(householdId, { name: 'private' });
		await database.householdAppliances.toCollection().modify((appliance) => {
			if (appliance.householdId === householdId) Object.assign(appliance, { notes: 'private' });
		});
		await database.meals.where('id').anyOf(liveMealIds).modify({ title: 'private' });
		await planRecipeAsMeal(database, context, alice.recipe.id, { date: '2099-01-02' });
		await database.recipeVersions.toCollection().modify((version) => {
			Object.assign(version.recipe as object, { title: 'private' });
		});
		await database.mealCheckIns.where('mealId').anyOf(liveMealIds).modify({ reason: 'private' });
		await database.unitAliases.update(grams.id, { pluralAlias: 'private' });
		await database.foodAliases
			.where('submittedByUserId')
			.equals('user_alice')
			.modify({ alias: 'private' });
		await remove();

		await expect(backup()).resolves.toEqual(removed);
		const views = await listHouseholdsForProfile(database, bob.profileId);
		expect(views).toMatchObject([{ detached: true, household: { name: 'Family kitchen' } }]);
		const copyId = views[0]!.household.householdId;
		await expect(database.uiState.get(`activeHouseholdId:${bob.profileId}`)).resolves.toMatchObject(
			{ value: copyId }
		);
		await forkDetachedHouseholdSnapshot(database, {
			profileId: bob.profileId,
			householdId: copyId
		});
		expect(JSON.stringify(await backup())).not.toContain('private');
		// Alice's household keeps its records, and the copy adds nothing to upload.
		expect((await database.meals.bulkGet(liveMealIds)).every(Boolean)).toBe(true);
		const queued = await database.outbox.toArray();
		expect(queued.slice(0, outbox.length)).toEqual(outbox);
		expect(queued.map(({ scopeId }) => scopeId)).not.toContain(copyId);

		// Deleting the copy takes its foods and names along, unless the fork uses them.
		await deleteLocalHousehold(database, { profileId: bob.profileId, householdId: copyId });
		await expect(listHouseholdsForProfile(database, bob.profileId)).resolves.toMatchObject([
			{ detached: false }
		]);
		await expect(
			database.unitAliases.filter(({ alias }) => alias === 'scoop').count()
		).resolves.toBe(2);
	});

	test('the import preview never shows a name from someone else on this device', async () => {
		const database = await openDatabase();
		// Carol shares her food with Alice, and with Bob in another household. Only Bob named it.
		const { profileId } = await seedIdentity(database);
		const membership = (await database.memberships.toCollection().first())!;
		const carol = { ...membership, workosUserId: 'user_carol' };
		await database.memberships.bulkPut([
			{ ...carol, membershipId: 'carol' },
			{ ...carol, membershipId: 'carol_two', householdId: 'org_two' },
			{ ...carol, membershipId: 'bob_two', householdId: 'org_two', workosUserId: 'user_bob' }
		]);
		const food = submittedFood(uuidv7(), 'user_carol');
		await database.foods.put(food);
		await database.foodAliases.put({
			...inReview('user_bob'),
			id: uuidv7(),
			foodId: food.id,
			alias: 'Bob’s secret sauce',
			pluralAlias: null,
			locale: 'en-US',
			sourceDomain: null,
			defaultForLocale: false,
			defaultMeasureUnitId: null,
			defaultMeasureBaseUnitId: null
		});
		await database.userFoodPreferences.put({
			id: uuidv7(),
			workosUserId: 'user_alice',
			foodId: food.id,
			preference: 'like',
			schemaVersion: 1,
			revision: 1,
			createdAt: at(10),
			updatedAt: at(10),
			deletedAt: null,
			conflictClocks: {}
		});
		const archive = await decodePortableArchive(
			await exportPortableArchive(database, profileId, { createdAt: at(13) })
		);
		await database.userFoodPreferences.toCollection().modify({ preference: 'dislike' });

		const { collisions } = await planPortableImport(database, archive, profileId);

		// Without a name, the dialog says what kind of record it is.
		expect(collisions.map(({ store, label }) => [store, label])).toEqual([
			['userFoodPreferences', '']
		]);
	});

	test('a food someone can’t eat stays in backups once the household that named it is gone', async () => {
		const database = await openDatabase();
		const { profileId } = await seedIdentity(database);
		const avoided = {
			id: uuidv7(),
			workosUserId: 'user_alice',
			foodId: uuidv7(),
			foodName: 'Peanut crisp',
			preference: 'disallowed' as const,
			schemaVersion: 1 as const,
			revision: 1,
			createdAt: at(10),
			updatedAt: at(10),
			deletedAt: null,
			conflictClocks: {}
		};
		await database.userFoodPreferences.put(avoided);
		const archive = await decodePortableArchive(
			await exportPortableArchive(database, profileId, { createdAt: at(13) })
		);
		const recovery = await exportRecoveryArchives(database);
		expect(recovery.skipped.userFoodPreferences).toBeUndefined();
		const restore = async () => {
			const plan = await planPortableImport(database, archive, profileId);
			expect(plan.collisions).toEqual([]);
			await commitPortableImport(database, plan);
			return database.userFoodPreferences.toArray();
		};
		const restored = [{ id: avoided.id, foodId: avoided.foodId, foodName: 'Peanut crisp' }];

		// Over the same preference from before it had a name, and on a device without it.
		await database.userFoodPreferences.update(avoided.id, { foodName: null });
		await expect(restore()).resolves.toMatchObject(restored);
		await database.userFoodPreferences.clear();
		await expect(restore()).resolves.toMatchObject(restored);
	});

	test('a backup from an app that kept reasons restores the food preference without its reason', async () => {
		const database = await openDatabase();
		const { profileId } = await seedContent(database);
		const archive = await collectPortableArchive(database, profileId, { createdAt: at(13) });
		const reason = 'Allergy';
		const older = {
			...archive,
			preferences: {
				...archive.preferences,
				userFoodPreferences: archive.preferences.userFoodPreferences.map((row) => ({
					...row,
					reason
				}))
			},
			manifest: {
				...archive.manifest,
				files: archive.manifest.files.map((file) =>
					file.name === 'preferences.json'
						? { ...file, bytes: file.bytes + `,"reason":"${reason}"`.length }
						: file
				)
			}
		};
		const restored = await decodePortableArchive(await createPortableArchiveBlob(older));
		const [stored] = await database.userFoodPreferences.toArray();

		// It is the same preference as the one on the device.
		const { collisions } = await planPortableImport(database, restored, profileId);
		expect(collisions.filter(({ store }) => store === 'userFoodPreferences')).toEqual([]);

		await database.userFoodPreferences.clear();
		await commitPortableImport(database, await planPortableImport(database, restored, profileId));
		const [row, ...others] = await database.userFoodPreferences.toArray();
		expect(others).toEqual([]);
		expect(row).toMatchObject({ id: stored!.id, preference: 'like' });
		expect(row).not.toHaveProperty('reason');
	});

	test('restoring a backup reuses a name the household kept from someone who left', async () => {
		const database = await openDatabase();
		const { profileId, householdId } = await seedIdentity(database);
		const kept = scoop(uuidv7(), 'user_left', 'scoops');
		await database.unitAliases.put(kept);
		await database.householdUnitDisplayPreferences.put({
			id: uuidv7(),
			householdId,
			baseUnitId: 'grams',
			locale: 'en-US',
			preferredUnitId: 'grams',
			preferredUnitAliasId: kept.id,
			schemaVersion: 1,
			revision: 1,
			createdAt: at(10),
			updatedAt: at(10),
			deletedAt: null,
			conflictClocks: {}
		});
		const archive = await decodePortableArchive(
			await exportPortableArchive(database, profileId, { createdAt: at(13) })
		);
		expect(archive.taxonomy.unitAliases.map(({ id }) => id)).toEqual([kept.id]);

		const plan = await planPortableImport(database, archive, profileId);

		expect(plan.unresolvedCollisionIds).toEqual([]);
		expect(plan.writes.get('unitAliases') ?? []).toEqual([]);
	});

	test.each([
		{ local: 'the same name', importer: 'user_alice', submitter: 'user_stranger', sameId: false },
		{ local: 'a newer edit', importer: 'user_bob', submitter: 'user_alice', sameId: true },
		{ local: 'an ID', importer: 'user_alice', submitter: 'user_stranger', sameId: true }
	])('never reuses $local another profile on this device has in review', async (scenario) => {
		const source = await openDatabase();
		const { profileId, workosUserId } = await seedIdentity(source, { withHousehold: false });
		const archivedId = uuidv7();
		await source.unitAliases.put(scoop(archivedId, workosUserId, 'scoops'));
		await source.userUnitDisplayPreferences.put({
			id: uuidv7(),
			workosUserId,
			baseUnitId: 'grams',
			locale: 'en-US',
			preferredUnitId: 'grams',
			preferredUnitAliasId: archivedId,
			schemaVersion: 1,
			revision: 1,
			createdAt: at(10),
			updatedAt: at(10),
			deletedAt: null,
			conflictClocks: {}
		});
		const archive = await decodePortableArchive(
			await exportPortableArchive(source, profileId, { createdAt: at(13) })
		);

		const target = await openDatabase();
		const targetIdentity = await seedIdentity(target, {
			withHousehold: false,
			workosUserId: scenario.importer
		});
		const privateId = scenario.sameId ? archivedId : uuidv7();
		await target.unitAliases.put(scoop(privateId, scenario.submitter, 'private plural'));
		await commitPortableImport(
			target,
			await planPortableImport(target, archive, targetIdentity.profileId)
		);

		const preference = await target.userUnitDisplayPreferences.toCollection().first();
		await expect(target.unitAliases.get(preference!.preferredUnitAliasId!)).resolves.toMatchObject({
			submittedByUserId: scenario.importer,
			pluralAlias: 'scoops'
		});
		await expect(target.unitAliases.get(privateId)).resolves.toMatchObject({
			submittedByUserId: scenario.submitter,
			pluralAlias: 'private plural'
		});
	});

	test('restoring one household never gives it a name only another household can see', async () => {
		// Alice shares one household with Carol, and another with Bob, who has the same name in review.
		const database = await openDatabase();
		const { profileId, householdId } = await seedIdentity(database);
		const membership = (await database.memberships.toCollection().first())!;
		await database.memberships.bulkPut([
			{ ...membership, membershipId: 'carol', workosUserId: 'user_carol' },
			{ ...membership, membershipId: 'alice_two', householdId: 'org_two' },
			{
				...membership,
				membershipId: 'bob_two',
				householdId: 'org_two',
				workosUserId: 'user_bob'
			}
		]);
		const own = scoop(uuidv7(), 'user_alice', 'scoops');
		await database.unitAliases.put(own);
		await database.householdUnitDisplayPreferences.put({
			id: uuidv7(),
			householdId,
			baseUnitId: 'grams',
			locale: 'en-US',
			preferredUnitId: 'grams',
			preferredUnitAliasId: own.id,
			schemaVersion: 1,
			revision: 1,
			createdAt: at(10),
			updatedAt: at(10),
			deletedAt: null,
			conflictClocks: {}
		});
		const archive = await decodePortableArchive(
			await exportPortableArchive(database, profileId, { createdAt: at(13) })
		);
		await database.unitAliases.delete(own.id);
		await database.householdUnitDisplayPreferences.clear();
		const bobs = scoop(uuidv7(), 'user_bob', 'private plural');
		await database.unitAliases.put(bobs);

		await commitPortableImport(database, await planPortableImport(database, archive, profileId));

		const preference = await database.householdUnitDisplayPreferences.toCollection().first();
		expect(preference?.preferredUnitAliasId).toBe(own.id);
		await expect(database.unitAliases.get(own.id)).resolves.toMatchObject({
			pluralAlias: 'scoops'
		});
	});

	/**
	 * Alice, Bob and Carol share a household, and Alice shares another one with Bob. Theirs uses
	 * Bob's name for grams and Bob's food, which he weighed in a unit of his own.
	 */
	const seedBobsCatalog = async () => {
		const database = await openDatabase();
		const carol = await seedIdentity(database, {
			withHousehold: false,
			workosUserId: 'user_carol'
		});
		const { profileId, householdId } = await seedIdentity(database);
		const membership = (await database.memberships.toCollection().first())!;
		const bob = { ...membership, workosUserId: 'user_bob' };
		await database.memberships.bulkPut([
			{ ...membership, membershipId: 'carol', workosUserId: 'user_carol' },
			{ ...bob, membershipId: 'bob' },
			{ ...bob, membershipId: 'bob_two', householdId: 'org_two' },
			{ ...membership, membershipId: 'alice_two', householdId: 'org_two' }
		]);
		const name = scoop(uuidv7(), 'user_bob', 'scoops');
		const food = submittedFood(uuidv7(), 'user_bob');
		const foodName = {
			...inReview('user_bob'),
			id: uuidv7(),
			foodId: food.id,
			alias: 'Bob’s mix',
			pluralAlias: null,
			locale: 'en-US',
			sourceDomain: null,
			defaultForLocale: false,
			defaultMeasureUnitId: null,
			defaultMeasureBaseUnitId: null
		};
		const unit = {
			...inReview('user_bob'),
			id: uuidv7(),
			baseUnitId: 'grams',
			toBaseFactor: 30,
			toBaseOffset: 0
		};
		const unitName = {
			...scoop(uuidv7(), 'user_bob', 'dollops'),
			unitId: unit.id,
			alias: 'dollop'
		};
		await database.units.put(unit);
		await database.unitAliases.bulkPut([name, unitName]);
		await database.foods.put(food);
		// Alice gave his food a name too.
		await database.foodAliases.bulkPut([
			foodName,
			{ ...foodName, ...inReview('user_alice'), id: uuidv7(), alias: 'Alice’s name' }
		]);
		await database.foodWeights.put({
			...inReview('user_bob'),
			id: uuidv7(),
			foodId: food.id,
			unitId: unit.id,
			grams: 30
		});
		const row = {
			locale: 'en-US',
			schemaVersion: 1,
			revision: 1,
			createdAt: at(10),
			updatedAt: at(10),
			deletedAt: null,
			conflictClocks: {}
		} as const;
		await database.householdUnitDisplayPreferences.put({
			...row,
			id: uuidv7(),
			householdId,
			baseUnitId: 'grams',
			preferredUnitId: 'grams',
			preferredUnitAliasId: name.id
		});
		await database.householdFoodDisplayPreferences.put({
			...row,
			id: uuidv7(),
			householdId,
			foodId: food.id,
			preferredFoodAliasId: null,
			preferredMeasureUnitId: null,
			preferredMeasureBaseUnitId: null
		});
		const archive = await decodePortableArchive(
			await exportPortableArchive(database, profileId, { createdAt: at(13) })
		);
		return { database, archive, profileId, carol, name, foodName, unitName };
	};

	test.each([
		{ since: 'left every household', left: ['bob', 'bob_two'], edits: 'all' },
		{ since: 'stayed in another one of hers', left: ['bob'], edits: 'all' },
		{ since: 'only renamed a unit he weighed with', left: ['bob'], edits: 'unit' }
	])('an old backup never reveals later edits of someone who $since', async ({ left, edits }) => {
		const { database, archive, profileId, carol, name, foodName, unitName } =
			await seedBobsCatalog();
		await database.memberships.bulkDelete(left);
		await database.householdUnitDisplayPreferences.clear();
		await database.householdFoodDisplayPreferences.clear();
		await database.unitAliases.put({ ...unitName, revision: 2, pluralAlias: 'private dollops' });
		if (edits === 'all') {
			await database.unitAliases.put({ ...name, revision: 2, pluralAlias: 'private plural' });
			await database.foodAliases.put({ ...foodName, revision: 2, alias: 'private mix' });
		}

		await commitPortableImport(database, await planPortableImport(database, archive, profileId));

		const blob = await exportPortableArchive(database, carol.profileId, { createdAt: at(14) });
		const exported = await decodePortableArchive(blob);
		expect(JSON.stringify(exported)).not.toContain('private');
		expect(JSON.stringify(exported)).not.toContain('user_bob');
		expect(exported.taxonomy.unitAliases.map(({ pluralAlias }) => pluralAlias).toSorted()).toEqual([
			'dollops',
			'scoops'
		]);
		const { foodId } = exported.preferences.householdFoodDisplayPreferences[0]!;
		expect(
			exported.taxonomy.foodAliases.filter((row) => row.foodId === foodId).map(({ alias }) => alias)
		).toContain('Bob’s mix');

		// Everything the export refers to is in it, so it restores on a new device.
		const fresh = await openDatabase();
		const { profileId: freshId } = await seedIdentity(fresh, {
			withHousehold: false,
			workosUserId: 'user_carol'
		});
		await expect(planPortableImport(fresh, exported, freshId)).resolves.toMatchObject({
			unresolvedCollisionIds: []
		});
	});

	test('a choice for a changed food still counts when the import is planned again', async () => {
		const { database, archive, profileId, foodName } = await seedBobsCatalog();
		await database.memberships.bulkDelete(['bob']);
		await database.foodAliases.put({ ...foodName, revision: 2, alias: 'private mix' });
		await database.householdFoodDisplayPreferences
			.toCollection()
			.modify({ preferredMeasureUnitId: 'grams', preferredMeasureBaseUnitId: 'grams' });
		const preview = await planPortableImport(database, archive, profileId);
		expect(preview.collisions.map(({ store }) => store)).toEqual([
			'householdFoodDisplayPreferences'
		]);

		const keep = await planPortableImport(
			database,
			archive,
			profileId,
			bulkResolutions(preview.collisions, 'keep-local')
		);
		expect(keep.unresolvedCollisionIds).toEqual([]);
		// Nothing needs a copy of the archived food, so none is made.
		expect(keep.writes.has('foods')).toBe(false);

		const replace = await planPortableImport(
			database,
			archive,
			profileId,
			bulkResolutions(preview.collisions, 'replace')
		);
		expect(replace.unresolvedCollisionIds).toEqual([]);
		await commitPortableImport(database, replace);
		const { foodId } = (await database.householdFoodDisplayPreferences.toCollection().first())!;
		await expect(database.foods.get(foodId)).resolves.toMatchObject({
			submittedByUserId: 'user_alice'
		});
	});

	test('removing a profile leaves every name another profile uses', async () => {
		// Alice restores Bob's household as her own copy on the device they share. Her personal
		// setting uses another name of his, from a household they were both in once.
		const database = await openDatabase();
		const bob = await seedIdentity(database, { withHousehold: true, workosUserId: 'user_bob' });
		const alice = await seedIdentity(database, { withHousehold: false });
		const restored = scoop(uuidv7(), 'user_bob', 'scoops');
		const kept = { ...scoop(uuidv7(), 'user_bob', 'ladles'), alias: 'ladle' };
		const unused = { ...scoop(uuidv7(), 'user_bob', 'pinches'), alias: 'pinch' };
		await database.unitAliases.bulkPut([restored, kept, unused]);
		const preference = {
			baseUnitId: 'grams',
			locale: 'en-US',
			preferredUnitId: 'grams',
			schemaVersion: 1,
			revision: 1,
			createdAt: at(10),
			updatedAt: at(10),
			deletedAt: null,
			conflictClocks: {}
		} as const;
		await database.householdUnitDisplayPreferences.put({
			...preference,
			id: uuidv7(),
			householdId: bob.householdId,
			preferredUnitAliasId: restored.id
		});
		await database.userUnitDisplayPreferences.put({
			...preference,
			id: uuidv7(),
			workosUserId: 'user_alice',
			preferredUnitAliasId: kept.id
		});
		const archive = await decodePortableArchive(
			await exportPortableArchive(database, bob.profileId, { createdAt: at(13) })
		);
		await commitPortableImport(
			database,
			await planPortableImport(database, archive, alice.profileId)
		);

		await removeProfileFromDevice(database, bob.profileId);

		const copy = (await database.householdUnitDisplayPreferences.toCollection().first())!;
		await expect(database.unitAliases.get(copy.preferredUnitAliasId!)).resolves.toMatchObject({
			alias: 'scoop',
			submittedByUserId: 'user_alice'
		});
		await expect(database.unitAliases.get(kept.id)).resolves.toMatchObject({ alias: 'ladle' });
		await expect(database.unitAliases.get(unused.id)).resolves.toBeUndefined();
		// The backup held all three names, so Alice has each as her own.
		const alices = await database.unitAliases
			.where('submittedByUserId')
			.equals('user_alice')
			.toArray();
		expect(alices.map(({ alias }) => alias).toSorted()).toEqual(['ladle', 'pinch', 'scoop']);
	});

	test('restoring an unchanged backup adds nothing, whoever has left since', async () => {
		const { database, profileId } = await seedBobsCatalog();
		// Nothing uses this name of Bob's, and Alice still sees it in their other household.
		await database.unitAliases.put({
			...scoop(uuidv7(), 'user_bob', 'pinches'),
			alias: 'pinch'
		});
		const archive = await decodePortableArchive(
			await exportPortableArchive(database, profileId, { createdAt: at(13) })
		);
		await database.memberships.bulkDelete(['bob']);

		const plan = await planPortableImport(database, archive, profileId);

		expect(plan.unresolvedCollisionIds).toEqual([]);
		expect([...plan.writes.keys()]).toEqual(['userAttributions']);
	});

	test('restoring the same backup twice makes one copy of a food nobody can see', async () => {
		const { database, archive, profileId } = await seedBobsCatalog();
		await database.memberships.bulkDelete(['bob', 'bob_two']);
		await database.householdUnitDisplayPreferences.clear();
		await database.householdFoodDisplayPreferences.clear();
		const own = async () => ({
			foods: await database.foods.where('submittedByUserId').equals('user_alice').count(),
			names: await database.foodAliases.where('submittedByUserId').equals('user_alice').count()
		});

		await commitPortableImport(database, await planPortableImport(database, archive, profileId));
		const once = await own();
		await database.householdUnitDisplayPreferences.clear();
		await database.householdFoodDisplayPreferences.clear();
		await commitPortableImport(database, await planPortableImport(database, archive, profileId));

		expect(once.foods).toBe(1);
		await expect(own()).resolves.toEqual(once);
	});

	test('importing a backup again names the food a conflict is about', async () => {
		const { database, archive, profileId } = await seedBobsCatalog();
		await database.memberships.bulkDelete(['bob', 'bob_two']);
		await database.householdUnitDisplayPreferences.clear();
		await database.householdFoodDisplayPreferences.clear();
		await commitPortableImport(database, await planPortableImport(database, archive, profileId));
		await database.householdFoodDisplayPreferences.toCollection().modify({
			preferredMeasureUnitId: 'grams',
			preferredMeasureBaseUnitId: 'grams'
		});

		const { collisions } = await planPortableImport(database, archive, profileId);

		expect(collisions.map(({ store, label }) => [store, label])).toEqual([
			['householdFoodDisplayPreferences', 'Bob’s mix']
		]);
	});

	test('restoring a backup again never leads to a unit its submitter renamed in between', async () => {
		const { database, archive, profileId, carol, foodName, unitName } = await seedBobsCatalog();
		await database.memberships.bulkDelete(['bob', 'bob_two']);
		await database.foodAliases.put({ ...foodName, revision: 2, alias: 'private mix' });
		const restore = async () => {
			await database.householdFoodDisplayPreferences.clear();
			await commitPortableImport(database, await planPortableImport(database, archive, profileId));
		};
		await restore();
		await database.unitAliases.put({ ...unitName, revision: 2, pluralAlias: 'private dollops' });
		await restore();

		const exported = JSON.stringify(
			await decodePortableArchive(
				await exportPortableArchive(database, carol.profileId, { createdAt: at(14) })
			)
		);
		expect(exported).not.toContain('private');
		expect(exported).toContain('dollops');
	});

	test.each([
		{ setting: 'is restored again', clearsAgain: true },
		{ setting: 'is still there', clearsAgain: false }
	])('a newer backup adds its new names when the setting $setting', async ({ clearsAgain }) => {
		const { database, archive, profileId, foodName } = await seedBobsCatalog();
		await database.foodAliases.put({ ...foodName, id: uuidv7(), alias: 'Bob’s second name' });
		const newer = await decodePortableArchive(
			await exportPortableArchive(database, profileId, { createdAt: at(14) })
		);
		await database.memberships.bulkDelete(['bob', 'bob_two']);

		for (const backup of [archive, newer]) {
			if (backup === archive || clearsAgain) {
				await database.householdUnitDisplayPreferences.clear();
				await database.householdFoodDisplayPreferences.clear();
			}
			await commitPortableImport(database, await planPortableImport(database, backup, profileId));
		}

		const { foodId } = (await database.householdFoodDisplayPreferences.toCollection().first())!;
		const names = await database.foodAliases.filter((row) => row.foodId === foodId).toArray();
		expect(names.map(({ alias }) => alias).toSorted()).toEqual([
			'Alice’s name',
			'Bob’s mix',
			'Bob’s second name'
		]);
	});

	test('restoring your own name for a food never leads to a unit its submitter renamed', async () => {
		const { database, profileId, carol, unitName } = await seedBobsCatalog();
		const food = { ...submittedFood(uuidv7()), status: 'in_production', source: 'ai' } as const;
		const name = {
			...inReview(),
			id: uuidv7(),
			foodId: food.id,
			alias: 'Alice’s flour',
			pluralAlias: null,
			locale: 'en-US',
			sourceDomain: null,
			defaultForLocale: false,
			defaultMeasureUnitId: unitName.unitId,
			defaultMeasureBaseUnitId: 'grams'
		};
		await database.foods.put({ ...food, submittedByUserId: null });
		await database.foodAliases.put(name);
		await database.householdFoodDisplayPreferences.toCollection().modify({
			foodId: food.id,
			preferredFoodAliasId: name.id
		});
		const archive = await decodePortableArchive(
			await exportPortableArchive(database, profileId, { createdAt: at(13) })
		);
		await database.householdFoodDisplayPreferences.clear();
		await database.memberships.bulkDelete(['bob', 'bob_two']);
		await database.unitAliases.put({ ...unitName, revision: 2, pluralAlias: 'private dollops' });

		await commitPortableImport(database, await planPortableImport(database, archive, profileId));

		const exported = JSON.stringify(
			await decodePortableArchive(
				await exportPortableArchive(database, carol.profileId, { createdAt: at(14) })
			)
		);
		expect(exported).toContain('Alice’s flour');
		expect(exported).not.toContain('private');
	});

	test('someone else’s backup never replaces your own setting for their food', async () => {
		// Bob shares one household with Alice, and has another one without her.
		const database = await openDatabase();
		const alice = await seedIdentity(database);
		const bob = await seedIdentity(database, { withHousehold: false, workosUserId: 'user_bob' });
		const membership = (await database.memberships.toCollection().first())!;
		await database.memberships.bulkPut([
			{ ...membership, membershipId: 'bob', workosUserId: 'user_bob' },
			{ ...membership, membershipId: 'bob_own', workosUserId: 'user_bob', householdId: 'org_bob' }
		]);
		const food = submittedFood(uuidv7(), 'user_alice');
		await database.foods.put(food);
		const preference = (workosUserId: string, value: 'like' | 'disallowed') => ({
			id: uuidv7(),
			workosUserId,
			foodId: food.id,
			preference: value,
			schemaVersion: 1 as const,
			revision: 1,
			createdAt: at(10),
			updatedAt: at(10),
			deletedAt: null,
			conflictClocks: {}
		});
		const bobs = preference('user_bob', 'disallowed');
		await database.userFoodPreferences.bulkPut([preference('user_alice', 'like'), bobs]);
		const archive = await decodePortableArchive(
			await exportPortableArchive(database, alice.profileId, { createdAt: at(13) })
		);

		const preview = await planPortableImport(database, archive, bob.profileId);
		await commitPortableImport(
			database,
			await planPortableImport(
				database,
				archive,
				bob.profileId,
				bulkResolutions(preview.collisions, 'replace')
			)
		);

		await expect(database.userFoodPreferences.get(bobs.id)).resolves.toMatchObject({
			foodId: food.id,
			preference: 'disallowed'
		});
	});

	test('a restored name follows its unit when the original can be used again', async () => {
		// Bob's unit has a name from Dana. Both left Alice's household, and only Bob came back.
		const { database, profileId, unitName } = await seedBobsCatalog();
		await database.memberships.bulkDelete(['bob_two', 'alice_two']);
		const bob = (await database.memberships.get('bob'))!;
		await database.memberships.put({ ...bob, membershipId: 'dana', workosUserId: 'user_dana' });
		await database.unitAliases.put({
			...unitName,
			id: uuidv7(),
			submittedByUserId: 'user_dana',
			alias: 'splodge'
		});
		const archive = await decodePortableArchive(
			await exportPortableArchive(database, profileId, { createdAt: at(13) })
		);
		await database.memberships.bulkDelete(['bob', 'dana']);
		const restore = async () => {
			await database.householdUnitDisplayPreferences.clear();
			await database.householdFoodDisplayPreferences.clear();
			await commitPortableImport(database, await planPortableImport(database, archive, profileId));
		};
		await restore();

		await database.memberships.put(bob);
		await restore();

		const names = await database.unitAliases
			.filter((row) => row.unitId === unitName.unitId && row.submittedByUserId === 'user_alice')
			.toArray();
		expect(names.map(({ alias }) => alias)).toEqual(['splodge']);
	});

	test('a correction does not bring the private name it corrects into a backup', async () => {
		const { database, carol } = await seedBobsCatalog();
		const alices = (await database.foodAliases
			.where('submittedByUserId')
			.equals('user_alice')
			.first())!;
		await database.foodAliases.put({
			...alices,
			id: uuidv7(),
			submittedByUserId: 'user_bob',
			alias: 'Bob’s correction',
			correctsId: alices.id
		});
		await database.memberships.where('workosUserId').equals('user_alice').delete();
		await database.foodAliases.put({ ...alices, revision: 2, alias: 'private name' });

		const exported = await decodePortableArchive(
			await exportPortableArchive(database, carol.profileId, { createdAt: at(14) })
		);

		const names = exported.taxonomy.foodAliases.map(({ alias }) => alias);
		expect(names).toEqual(['Bob’s mix']);
	});

	test('removing a profile keeps what another person’s correction points at', async () => {
		const database = await openDatabase();
		const bob = await seedIdentity(database, { withHousehold: false, workosUserId: 'user_bob' });
		await seedIdentity(database, { withHousehold: false });
		const corrected = scoop(uuidv7(), 'user_bob', 'scoops');
		await database.unitAliases.bulkPut([
			corrected,
			{ ...scoop(uuidv7(), 'user_alice', 'scoopfuls'), correctsId: corrected.id } as never
		]);

		await removeProfileFromDevice(database, bob.profileId);

		await expect(database.unitAliases.get(corrected.id)).resolves.toBeDefined();
	});

	test('preflights primary and natural-key collisions and supports keep, replace, and copy', async () => {
		const recipeId = uuidv7();
		const source = await openDatabase();
		const seeded = await seedContent(source, recipeId);
		const archive = await decodePortableArchive(
			await exportPortableArchive(source, seeded.profileId, { createdAt: at(13) })
		);
		const target = await openDatabase();
		const targetIdentity = await seedIdentity(target);
		await commitImportedRecipeCandidate(
			target,
			{
				authSlotId: 'slot-target',
				ownerUserId: 'user_alice',
				originDeviceId: deviceId,
				occurredAt: at(14)
			},
			candidate('Different local soup'),
			recipeId
		);
		await target.userFoodPreferences.put({
			id: uuidv7(),
			workosUserId: 'user_alice',
			foodId: tomatoFoodId,
			preference: 'dislike',
			schemaVersion: 1,
			revision: 1,
			createdAt: at(14),
			updatedAt: at(14),
			deletedAt: null,
			conflictClocks: {}
		});

		const preview = await planPortableImport(target, archive, targetIdentity.profileId);
		const recipeCollision = preview.collisions.find(({ store }) => store === 'recipes');
		const naturalCollision = preview.collisions.find(
			({ store }) => store === 'userFoodPreferences'
		);
		expect(recipeCollision).toMatchObject({
			kind: 'primary-id',
			allowedResolutions: ['keep-local', 'replace', 'import-as-copy']
		});
		expect(naturalCollision).toMatchObject({ kind: 'natural-key' });
		expect(preview.unresolvedCollisionIds.length).toBeGreaterThanOrEqual(2);
		const keepAll = Object.fromEntries(
			preview.collisions.map(({ collisionId }) => [collisionId, 'keep-local' as const])
		);

		const keepPlan = await planPortableImport(target, archive, targetIdentity.profileId, {
			...keepAll,
			[recipeCollision!.collisionId]: 'keep-local',
			[naturalCollision!.collisionId]: 'keep-local'
		});
		expect(keepPlan.writes.get('recipes') ?? []).toHaveLength(0);

		const replacePlan = await planPortableImport(target, archive, targetIdentity.profileId, {
			...keepAll,
			[recipeCollision!.collisionId]: 'replace',
			[naturalCollision!.collisionId]: 'replace'
		});
		expect(replacePlan.writes.get('recipes')?.[0]).toMatchObject({
			id: recipeId,
			title: 'Sunday soup'
		});

		const copyPlan = await planPortableImport(target, archive, targetIdentity.profileId, {
			...keepAll,
			[recipeCollision!.collisionId]: 'import-as-copy',
			[naturalCollision!.collisionId]: 'keep-local'
		});
		await commitPortableImport(target, copyPlan);
		await expect(target.recipes.count()).resolves.toBe(2);
		const copied = (await target.recipes.toArray()).find(({ id }) => id !== recipeId);
		expect(copied?.title).toBe('Sunday soup');
		const copiedInstructions = copied?.instructions as { id: string }[];
		const copiedEvents = copied?.instructionEvents as { recipeInstructionId: string }[];
		expect(copiedEvents[0]?.recipeInstructionId).toBe(copiedInstructions[0]?.id);
	});

	test('replaces a pulled natural-key match in place and queues its upsert under the profile slot', async () => {
		const source = await openDatabase();
		const seeded = await seedContent(source);
		const archive = await decodePortableArchive(
			await exportPortableArchive(source, seeded.profileId, { createdAt: at(13) })
		);
		const archived = archive.preferences.userFoodPreferences[0]!;
		const target = await openDatabase();
		const targetIdentity = await seedIdentity(target);
		await target.authSlots.put({
			authSlotId: 'slot-target',
			profileId: targetIdentity.profileId,
			workosUserId: 'user_alice',
			sessionState: 'authenticated',
			lastRefreshedAt: at(12),
			lastVerifiedAt: at(12),
			nextRetryAt: null,
			retryCount: 0
		});
		const localPreferenceId = uuidv7();
		await target.foods.put(submittedFood(tomatoFoodId));
		await target.userFoodPreferences.put({
			id: localPreferenceId,
			workosUserId: 'user_alice',
			foodId: tomatoFoodId,
			preference: 'dislike',
			schemaVersion: 1,
			revision: 1,
			createdAt: at(10),
			updatedAt: at(10),
			deletedAt: null,
			conflictClocks: {}
		});
		await target.backfillCheckpoints.put({
			scopeKind: 'user',
			scopeId: 'user_alice',
			entityKind: 'userFoodPreference',
			priorityBoundary: null,
			lastAggregateId: localPreferenceId,
			processedCount: 1,
			state: 'complete'
		});

		const preview = await planPortableImport(target, archive, targetIdentity.profileId);
		const natural = preview.collisions.find(
			({ store, kind }) => store === 'userFoodPreferences' && kind === 'natural-key'
		)!;
		const resolutions = Object.fromEntries(
			preview.collisions.map(({ collisionId }) => [
				collisionId,
				collisionId === natural.collisionId ? ('replace' as const) : ('keep-local' as const)
			])
		);
		const plan = await planPortableImport(target, archive, targetIdentity.profileId, resolutions);
		const syncEvents: unknown[] = [];
		const unsubscribe = subscribeLocalSyncRequests((event) => syncEvents.push(event));
		await commitPortableImport(target, plan);
		unsubscribe();

		// D1 keeps one row per natural key, so the archive content takes over the local ID
		// instead of a delete plus an insert that the server could apply out of order.
		await expect(target.userFoodPreferences.toArray()).resolves.toEqual([
			expect.objectContaining({
				id: localPreferenceId,
				preference: 'like',
				updatedAt: archived.updatedAt
			})
		]);
		const outbox = await target.outbox.where('aggregateId').equals(localPreferenceId).toArray();
		expect(outbox).toEqual([
			expect.objectContaining({
				authSlotId: 'slot-target',
				scopeKind: 'user',
				scopeId: 'user_alice',
				entityKind: 'userFoodPreference',
				operation: 'upsert',
				status: 'pending',
				occurredAt: expect.any(String)
			})
		]);
		expect(Date.parse(outbox[0]!.occurredAt)).toBeGreaterThan(Date.parse(archived.updatedAt));
		await expect(target.userFoodPreferences.get(localPreferenceId)).resolves.toMatchObject({
			conflictClocks: { row: { occurredAt: outbox[0]!.occurredAt } }
		});
		const replanned = await planPortableImport(target, archive, targetIdentity.profileId);
		expect(replanned.collisions.filter(({ store }) => store === 'userFoodPreferences')).toEqual([]);
		await expect(
			target.backfillCheckpoints.get(['user', 'user_alice', 'userFoodPreference'])
		).resolves.toBeUndefined();
		expect(syncEvents).toEqual([
			expect.objectContaining({
				databaseName: target.name,
				scopes: expect.arrayContaining([{ scopeKind: 'user', scopeId: 'user_alice' }])
			})
		]);
	});

	test('gives an active-household copy a fresh local admin membership', async () => {
		const source = await openDatabase();
		const seeded = await seedContent(source);
		const archive = await decodePortableArchive(
			await exportPortableArchive(source, seeded.profileId, { createdAt: at(13) })
		);
		const target = await openDatabase();
		const targetIdentity = await seedIdentity(target);
		await target.households.update(targetIdentity.householdId, { name: 'Different local kitchen' });

		const preview = await planPortableImport(target, archive, targetIdentity.profileId);
		const householdCollision = preview.collisions.find(({ store }) => store === 'households');
		expect(householdCollision).toMatchObject({ kind: 'primary-id' });
		const resolutions = Object.fromEntries(
			preview.collisions.map(({ collisionId }) => [collisionId, 'keep-local' as const])
		);
		const copyPlan = await planPortableImport(target, archive, targetIdentity.profileId, {
			...resolutions,
			[householdCollision!.collisionId]: 'import-as-copy'
		});
		await commitPortableImport(target, copyPlan);

		const copiedHousehold = (await target.households.toArray()).find(
			({ householdId }) => householdId !== targetIdentity.householdId
		);
		expect(copiedHousehold).toMatchObject({
			localOnly: true,
			deletionState: 'active',
			createdByUserId: 'user_alice'
		});
		await expect(
			target.memberships.where('householdId').equals(copiedHousehold!.householdId).first()
		).resolves.toMatchObject({
			status: 'active',
			workosUserId: 'user_alice',
			roleSlug: 'admin',
			source: 'localFork'
		});
	});

	test('the shipped names someone prefers and the ones they corrected survive a backup', async () => {
		const source = await openDatabase();
		const { profileId, workosUserId } = await seedIdentity(source);
		const correction = {
			...inReview(workosUserId),
			id: uuidv7(),
			foodId: 'garlic',
			alias: 'garlic bulb',
			pluralAlias: null,
			locale: 'en',
			sourceDomain: null,
			defaultForLocale: false,
			defaultMeasureUnitId: null,
			defaultMeasureBaseUnitId: null,
			correctsId: 'food_alias_seed_en_garlic_0'
		};
		await source.foodAliases.put(correction);
		await source.unitAliases.put({
			...inReview(workosUserId),
			id: uuidv7(),
			unitId: 'cloves',
			baseUnitId: 'cloves',
			alias: 'toe',
			pluralAlias: 'toes',
			locale: 'en-US',
			sourceDomain: null,
			defaultForLocale: false,
			correctsId: 'unit_alias_seed_en_us_cloves_0'
		});
		const stored = {
			workosUserId,
			schemaVersion: 1 as const,
			revision: 1,
			createdAt: at(10),
			updatedAt: at(10),
			deletedAt: null,
			conflictClocks: {}
		};
		await source.userFoodDisplayPreferences.put({
			...stored,
			id: uuidv7(),
			foodId: 'garlic',
			locale: 'nl-BE',
			preferredFoodAliasId: 'food_alias_seed_nl_be_garlic_0',
			preferredMeasureUnitId: null,
			preferredMeasureBaseUnitId: null
		});
		await source.userUnitDisplayPreferences.put({
			...stored,
			id: uuidv7(),
			baseUnitId: 'cloves',
			locale: 'nl-NL',
			preferredUnitId: 'cloves',
			preferredUnitAliasId: 'unit_alias_seed_nl_nl_cloves_1'
		});
		const archive = await decodePortableArchive(await exportPortableArchive(source, profileId));

		const target = await openDatabase();
		const importer = await seedIdentity(target, { withHousehold: false });
		await commitPortableImport(
			target,
			await planPortableImport(target, archive, importer.profileId)
		);

		await expect(target.foodAliases.toArray()).resolves.toMatchObject([
			{ alias: 'garlic bulb', correctsId: 'food_alias_seed_en_garlic_0' }
		]);
		await expect(target.userFoodDisplayPreferences.toArray()).resolves.toMatchObject([
			{ foodId: 'garlic', preferredFoodAliasId: 'food_alias_seed_nl_be_garlic_0' }
		]);
		await expect(target.unitAliases.toArray()).resolves.toMatchObject([
			{ alias: 'toe', correctsId: 'unit_alias_seed_en_us_cloves_0' }
		]);
		await expect(target.userUnitDisplayPreferences.toArray()).resolves.toMatchObject([
			{ preferredUnitId: 'cloves', preferredUnitAliasId: 'unit_alias_seed_nl_nl_cloves_1' }
		]);
	});

	test('remaps custom taxonomy dependencies before aliases and display preferences', async () => {
		const source = await openDatabase();
		const seeded = await seedIdentity(source, { withHousehold: false });
		const unitId = uuidv7();
		const foodId = uuidv7();
		const foodAliasId = uuidv7();
		const metadata = {
			schemaVersion: 1 as const,
			revision: 1,
			createdAt: at(10),
			updatedAt: at(10),
			deletedAt: null,
			conflictClocks: {}
		};
		await source.units.put({
			...inReview(seeded.workosUserId),
			id: unitId,
			baseUnitId: 'grams',
			toBaseFactor: 0.25,
			toBaseOffset: 0
		});
		await source.foods.put({
			...submittedFood(foodId, seeded.workosUserId),
			defaultMeasureUnitId: unitId,
			defaultMeasureBaseUnitId: 'grams'
		});
		await source.foodAliases.put({
			...inReview(seeded.workosUserId),
			id: foodAliasId,
			foodId,
			alias: 'house spice',
			pluralAlias: null,
			locale: 'en-US',
			sourceDomain: null,
			defaultForLocale: false,
			defaultMeasureUnitId: unitId,
			defaultMeasureBaseUnitId: 'grams'
		});
		await source.userFoodDisplayPreferences.put({
			...metadata,
			id: uuidv7(),
			workosUserId: seeded.workosUserId,
			foodId,
			locale: 'en-US',
			preferredFoodAliasId: foodAliasId,
			preferredMeasureUnitId: unitId,
			preferredMeasureBaseUnitId: 'grams'
		});

		const archive = await decodePortableArchive(
			await exportPortableArchive(source, seeded.profileId, { createdAt: at(13) })
		);
		const target = await openDatabase();
		const targetIdentity = await seedIdentity(target, {
			withHousehold: false,
			workosUserId: 'user_bob'
		});
		const plan = await planPortableImport(target, archive, targetIdentity.profileId);
		expect(plan.unresolvedCollisionIds).toEqual([]);
		await commitPortableImport(target, plan);

		const [importedUnit, importedFood, importedAlias] = await Promise.all([
			target.units.where('submittedByUserId').equals('user_bob').first(),
			target.foods.where('submittedByUserId').equals('user_bob').first(),
			target.foodAliases.where('submittedByUserId').equals('user_bob').first()
		]);
		const importedPreference = await target.userFoodDisplayPreferences
			.where('workosUserId')
			.equals('user_bob')
			.first();
		expect(importedUnit?.id).not.toBe(unitId);
		expect(importedFood).toMatchObject({ defaultMeasureUnitId: importedUnit?.id });
		expect(importedAlias).toMatchObject({
			foodId: importedFood?.id,
			defaultMeasureUnitId: importedUnit?.id
		});
		expect(importedPreference).toMatchObject({
			foodId: importedFood?.id,
			preferredFoodAliasId: importedAlias?.id,
			preferredMeasureUnitId: importedUnit?.id,
			preferredMeasureBaseUnitId: 'grams'
		});
	});

	test('rejects corrupt, unknown-path, and future-version archives', async () => {
		await expect(decodePortableArchive(new Blob(['not a zip']))).rejects.toMatchObject({
			code: 'invalid_zip'
		});

		const pathWriter = new ZipWriter(new BlobWriter('application/zip'));
		await pathWriter.add('../manifest.json', new TextReader('{}'));
		await expect(decodePortableArchive(await pathWriter.close())).rejects.toMatchObject({
			code: 'invalid_zip'
		});

		const source = await openDatabase();
		const seeded = await seedContent(source);
		const archive = await decodePortableArchive(
			await exportPortableArchive(source, seeded.profileId)
		);
		const future = structuredClone(archive);
		(future.manifest as { archiveFormatVersion: number }).archiveFormatVersion = 999;
		await expect(
			decodePortableArchive(await createPortableArchiveBlob(future as PortableArchive))
		).rejects.toMatchObject({ code: 'unsupported_version' });
	});

	test('rolls every store back when a compound uniqueness write fails', async () => {
		const source = await openDatabase();
		const seeded = await seedContent(source);
		const archive = await decodePortableArchive(
			await exportPortableArchive(source, seeded.profileId)
		);
		const target = await openDatabase();
		const targetIdentity = await seedIdentity(target, { withHousehold: false });
		const plan = await planPortableImport(target, archive, targetIdentity.profileId);
		const writes = new Map(plan.writes);
		const appliance = writes.get('householdAppliances')?.[0];
		expect(appliance).toBeDefined();
		writes.set('householdAppliances', [appliance!, { ...appliance!, id: uuidv7() }]);

		await expect(commitPortableImport(target, forkPlan(plan, writes))).rejects.toMatchObject({
			code: 'commit_failed'
		});
		await expect(target.households.count()).resolves.toBe(0);
		await expect(target.recipes.count()).resolves.toBe(0);
	});
});

describe('portable imports and sync', () => {
	const ownArchive = async (database: MaalDatabase, profileId: string) =>
		decodePortableArchive(await exportPortableArchive(database, profileId, { createdAt: at(13) }));

	const keepAll = (plan: PortableImportPlan) => bulkResolutions(plan.collisions, 'keep-local');

	test('a replaced row survives the next pull because it has a pending upsert', async () => {
		const source = await openDatabase();
		const seeded = await seedContent(source);
		const archive = await ownArchive(source, seeded.profileId);
		const archived = archive.preferences.userFoodPreferences[0]!;
		const target = await openDatabase();
		const targetIdentity = await seedIdentity(target);
		await target.foods.put({ ...archive.taxonomy.foods[0]!, conflictClocks: {} });
		const local = { ...archived, preference: 'dislike' as const, revision: 3, conflictClocks: {} };
		await target.userFoodPreferences.put(local);

		const preview = await planPortableImport(target, archive, targetIdentity.profileId);
		const collision = preview.collisions.find(({ store }) => store === 'userFoodPreferences')!;
		await commitPortableImport(
			target,
			await planPortableImport(target, archive, targetIdentity.profileId, {
				...keepAll(preview),
				[collision.collisionId]: 'replace'
			})
		);
		await expect(target.outbox.where('aggregateId').equals(archived.id).toArray()).resolves.toEqual(
			[
				expect.objectContaining({
					operation: 'upsert',
					status: 'pending',
					occurredAt: expect.any(String)
				})
			]
		);

		const remoteClock = { occurredAt: at(11), originDeviceId: uuidv7(), mutationId: uuidv7() };
		await applyUserPullPage(
			target,
			{ authSlotId: 'slot-target', workosUserId: 'user_alice' },
			{
				protocolVersion: CURRENT_PROTOCOL_VERSION,
				changes: [
					{
						sequence: 1,
						mutationId: remoteClock.mutationId,
						originDeviceId: remoteClock.originDeviceId,
						entityKind: 'userFoodPreference',
						entityId: archived.id,
						conflictGroups: ['row'],
						operation: 'upsert',
						resultingRevision: 4,
						occurredAt: at(11),
						receivedAt: at(11),
						aggregate: Schema.encodeSync(UserFoodPreferenceSchema)({
							...local,
							revision: 4,
							conflictClocks: { row: remoteClock }
						}),
						tombstoneExpiresAt: null
					}
				],
				throughSequence: 1,
				retainedFloor: 0,
				bootstrapGeneration: 1,
				hasMore: false
			}
		);
		await expect(target.userFoodPreferences.get(archived.id)).resolves.toMatchObject({
			preference: 'like'
		});
	});

	test('replacing a recipe from an archive keeps the version a past meal was cooked with', async () => {
		const database = await openDatabase();
		const seeded = await seedContent(database);
		const mealContext: MealCommandContext = {
			authSlotId: 'slot-alice',
			householdId: seeded.householdId,
			reporterUserId: seeded.workosUserId,
			originDeviceId: deviceId,
			occurredAt: at(12)
		};
		const past = await planRecipeAsMeal(database, mealContext, seeded.recipe.id, {
			date: '2020-01-01'
		});
		const upcoming = await planRecipeAsMeal(database, mealContext, seeded.recipe.id, {
			date: '2099-01-01'
		});
		const exported = await ownArchive(database, seeded.profileId);
		const archive = {
			...exported,
			recipes: {
				...exported.recipes,
				recipes: exported.recipes.recipes.map((recipe) => ({ ...recipe, title: 'Changed soup' }))
			}
		};

		const preview = await planPortableImport(database, archive, seeded.profileId);
		await commitPortableImport(
			database,
			await planPortableImport(database, archive, seeded.profileId, {
				...keepAll(preview),
				...Object.fromEntries(
					preview.collisions
						.filter(({ store }) => store === 'recipes')
						.map(({ collisionId }) => [collisionId, 'replace' as const])
				)
			})
		);

		const titles = new Map(
			(await listHouseholdMeals(database, seeded.householdId)).map(({ id, title }) => [id, title])
		);
		expect(titles.get(past.id)).toBe('Sunday soup');
		expect(titles.get(upcoming.id)).toBe('Changed soup');
	});

	test('a cooked meal still shows after its recipe and check-in are restored as a copy', async () => {
		const database = await openDatabase();
		const seeded = await seedContent(database);
		const mealContext: MealCommandContext = {
			authSlotId: 'slot-alice',
			householdId: seeded.householdId,
			reporterUserId: seeded.workosUserId,
			originDeviceId: deviceId,
			occurredAt: at(12)
		};
		const cooked = await planRecipeAsMeal(database, mealContext, seeded.recipe.id, {
			date: '2020-01-01'
		});
		await saveMealCheckIn(database, mealContext, cooked.id, {
			status: 'cooked',
			cookTimeMinutes: 30,
			verdict: 'repeat',
			reason: null
		});
		const archive = await ownArchive(database, seeded.profileId);
		await database.recipes.update(seeded.recipe.id, { title: 'Edited soup' });
		await database.mealCheckIns.where('mealId').equals(cooked.id).modify({ verdict: 'avoid' });

		// The meal follows the copy, so it asks for a choice too.
		const preview = await planPortableImport(database, archive, seeded.profileId, {
			[`recipes:primary-id:${seeded.recipe.id}`]: 'import-as-copy'
		});
		expect(preview.collisions).toContainEqual(
			expect.objectContaining({ store: 'meals', localId: cooked.id })
		);
		await commitPortableImport(
			database,
			await planPortableImport(database, archive, seeded.profileId, {
				...bulkResolutions(preview.collisions, 'replace'),
				[`recipes:primary-id:${seeded.recipe.id}`]: 'import-as-copy'
			})
		);

		const shown = await listHouseholdMeals(database, seeded.householdId);
		expect(shown.map(({ id }) => id)).toContain(cooked.id);
	});

	test('imported rows keep their archive timestamps, so importing again changes nothing', async () => {
		const source = await openDatabase();
		const seeded = await seedContent(source);
		const archive = await ownArchive(source, seeded.profileId);
		const target = await openDatabase();
		const targetIdentity = await seedIdentity(target);
		const first = await planPortableImport(target, archive, targetIdentity.profileId);
		await commitPortableImport(
			target,
			await planPortableImport(target, archive, targetIdentity.profileId, keepAll(first))
		);

		await expect(target.recipes.get(seeded.recipe.id)).resolves.toMatchObject({
			updatedAt: archive.recipes.recipes[0]!.updatedAt,
			conflictClocks: expect.objectContaining({
				header: expect.objectContaining({ occurredAt: archive.recipes.recipes[0]!.updatedAt })
			})
		});
		const second = await planPortableImport(target, archive, targetIdentity.profileId);
		expect(second.collisions).toEqual([]);
		expect(second.summary).toEqual({ userAttributions: 1 });
	});

	test('copying a household leaves recipes saved from the original household alone', async () => {
		const db = await openDatabase();
		const seeded = await seedContent(db);
		const archive = await ownArchive(db, seeded.profileId);
		await db.households.update(seeded.householdId, { name: 'Renamed locally' });
		const preview = await planPortableImport(db, archive, seeded.profileId);
		const household = preview.collisions.find(({ store }) => store === 'households')!;

		const plan = await planPortableImport(db, archive, seeded.profileId, {
			[household.collisionId]: 'import-as-copy'
		});
		expect(plan.collisions.map(({ store }) => store)).toEqual(['households']);
	});

	test('a backup of a household someone may only read opens as a copy of their own', async () => {
		const database = await openDatabase();
		const { householdId, profileId } = await seedContent(database);
		const archive = await ownArchive(database, profileId);
		const [membership] = await database.memberships.toArray();
		await database.memberships.update(membership!.membershipId, { permissions: ['meals:read'] });
		const before = await database.meals.where('householdId').equals(householdId).toArray();

		await commitPortableImport(database, await planPortableImport(database, archive, profileId));

		await expect(
			database.meals.where('householdId').equals(householdId).toArray()
		).resolves.toEqual(before);
		const copies = await database.households.filter(({ localOnly }) => localOnly).toArray();
		expect(copies).toHaveLength(1);
		await expect(
			database.meals.where('householdId').equals(copies[0]!.householdId).count()
		).resolves.toBe(before.length);
	});

	test('a non-member restore does not point synced recipes at its local-only household', async () => {
		const source = await openDatabase();
		const seeded = await seedContent(source);
		const archive = await ownArchive(source, seeded.profileId);
		const target = await openDatabase();
		const targetIdentity = await seedIdentity(target, { withHousehold: false });
		await commitPortableImport(
			target,
			await planPortableImport(target, archive, targetIdentity.profileId)
		);

		await expect(target.recipes.get(seeded.recipe.id)).resolves.toMatchObject({
			savedFromHouseholdId: null
		});
	});

	test('export and import round-trip both meal kinds', async () => {
		const source = await openDatabase();
		const seeded = await seedContent(source);
		const mealContext: MealCommandContext = {
			authSlotId: 'slot-alice',
			householdId: seeded.householdId,
			reporterUserId: seeded.workosUserId,
			originDeviceId: deviceId,
			occurredAt: at(12)
		};
		const following = await planRecipeAsMeal(source, mealContext, seeded.recipe.id, {
			date: '2026-08-30'
		});
		// Another member's recipe, shared with the household: the archive holds only Alice's recipes.
		const aliceMembership = (await source.memberships.toArray())[0]!;
		await source.memberships.put({
			...aliceMembership,
			membershipId: 'membership_bob',
			workosUserId: 'user_bob'
		});
		const bobsRecipe = await commitImportedRecipeCandidate(
			source,
			{ authSlotId: 'slot-bob', ownerUserId: 'user_bob', originDeviceId: deviceId },
			candidate('Bob’s stew')
		);
		const followingBobs = await planRecipeAsMeal(source, mealContext, bobsRecipe.id, {
			date: '2026-08-31'
		});

		const archive = await ownArchive(source, seeded.profileId);
		const archived = new Map(archive.meals.meals.map((meal) => [meal.id, meal]));
		expect(archived.get(seeded.meal.id)).toMatchObject({ title: 'Sunday soup' });
		expect(archived.get(following.id)).toMatchObject({
			followsRecipe: true,
			sourceRecipeId: seeded.recipe.id
		});
		expect(archived.get(following.id)).not.toHaveProperty('title');
		expect(archived.get(followingBobs.id)).toMatchObject({ title: 'Bob’s stew' });
		expect(archived.get(followingBobs.id)).not.toHaveProperty('followsRecipe');

		const target = await openDatabase();
		const targetIdentity = await seedIdentity(target);
		await commitPortableImport(
			target,
			await planPortableImport(target, archive, targetIdentity.profileId)
		);
		await expect(target.meals.get(following.id)).resolves.toMatchObject({
			followsRecipe: true,
			sourceRecipeId: seeded.recipe.id
		});
		await expect(target.meals.get(seeded.meal.id)).resolves.not.toHaveProperty('followsRecipe');
		const restored = new Map(
			(await listHouseholdMeals(target, seeded.householdId)).map((meal) => [meal.id, meal.title])
		);
		expect(restored).toEqual(
			new Map([
				[seeded.meal.id, 'Sunday soup'],
				[following.id, 'Sunday soup'],
				[followingBobs.id, 'Bob’s stew']
			])
		);
	});

	test('meal provenance to a recipe that is not on this device survives export and import', async () => {
		const source = await openDatabase();
		const seeded = await seedContent(source);
		const otherMembersRecipeId = uuidv7();
		await source.meals.update(seeded.meal.id, { sourceRecipeId: otherMembersRecipeId });
		const archive = await ownArchive(source, seeded.profileId);
		expect(archive.meals.meals[0]?.sourceRecipeId).toBe(otherMembersRecipeId);

		const replanned = await planPortableImport(source, archive, seeded.profileId);
		expect(replanned.collisions).toEqual([]);

		const target = await openDatabase();
		const targetIdentity = await seedIdentity(target);
		const plan = await planPortableImport(target, archive, targetIdentity.profileId);
		await commitPortableImport(
			target,
			await planPortableImport(target, archive, targetIdentity.profileId, keepAll(plan))
		);
		await expect(target.meals.get(seeded.meal.id)).resolves.toMatchObject({
			sourceRecipeId: otherMembersRecipeId
		});
	});

	test('collisions name the colliding record and bulk choices skip records that cannot take them', async () => {
		const source = await openDatabase();
		const seeded = await seedContent(source);
		const archive = await ownArchive(source, seeded.profileId);
		await source.households.update(seeded.householdId, { name: 'Renamed locally' });
		await source.recipes.update(seeded.recipe.id, { title: 'Local soup' });
		await source.userFoodPreferences.toCollection().modify({ preference: 'dislike' });

		const plan = await planPortableImport(source, archive, seeded.profileId);
		expect(plan.collisions.map(({ store, label }) => [store, label]).toSorted()).toEqual([
			['households', 'Family kitchen'],
			['recipes', 'Sunday soup'],
			['userFoodPreferences', 'Tomato']
		]);
		const copies = bulkResolutions(plan.collisions, 'import-as-copy');
		expect(Object.keys(copies)).toHaveLength(2);
		const resolved = await planPortableImport(source, archive, seeded.profileId, copies);
		expect(resolved.unresolvedCollisionIds).toEqual([
			plan.collisions.find(({ store }) => store === 'userFoodPreferences')!.collisionId
		]);
	});

	test('the recovery export is a portable archive the importer restores', async () => {
		const source = await openDatabase();
		const seeded = await seedContent(source);
		const recovery = await exportRecoveryArchives(source);
		expect(recovery.unreadable).toEqual([]);
		expect(recovery.archives.map(({ workosUserId }) => workosUserId)).toEqual([
			seeded.workosUserId
		]);
		const archive = await decodePortableArchive(recovery.archives[0]!.blob);
		expect(JSON.stringify(archive)).not.toContain('never-export-this');

		const target = await openDatabase();
		const targetIdentity = await seedIdentity(target, { withHousehold: false });
		await commitPortableImport(
			target,
			await planPortableImport(target, archive, targetIdentity.profileId)
		);
		await expect(target.recipes.get(seeded.recipe.id)).resolves.toMatchObject({
			title: 'Sunday soup'
		});
		await expect(target.meals.count()).resolves.toBe(1);
		await expect(target.mealCheckIns.count()).resolves.toBe(1);
	});

	test('the recovery export reports tables it could not read', async () => {
		const source = await openDatabase();
		await seedContent(source);
		const broken = {
			name: source.name,
			table: <T, TKey, TInsertType = T>(name: string) => {
				if (name === 'meals') throw new Error('The meals store is corrupt.');
				return source.table<T, TKey, TInsertType>(name);
			}
		};
		const recovery = await exportDecodableRecoveryData(broken, {
			recipes: Schema.Unknown,
			meals: Schema.Unknown
		});
		expect(recovery.records.recipes).toHaveLength(1);
		expect(recovery.unreadable).toEqual(['meals']);
	});
});

describe('what changes while someone reads the import preview', () => {
	/** An archive with a record of each kind, and a device of the same person without most of them. */
	const previewed = async () => {
		const source = await openDatabase();
		const { profileId, meal, recipe } = await seedContent(source);
		await planRecipeAsMeal(
			source,
			{
				authSlotId: 'slot-alice',
				householdId: 'org_family',
				reporterUserId: 'user_alice',
				originDeviceId: deviceId,
				occurredAt: at(12)
			},
			recipe.id,
			{ date: '2026-08-23' }
		);
		const archive = await collectPortableArchive(source, profileId);
		const target = await openDatabase();
		const importer = await seedIdentity(target);
		await target.householdAppliances.toCollection().modify({ notes: 'Gas' });
		const choices = bulkResolutions(
			(await planPortableImport(target, archive, importer.profileId)).collisions,
			'replace'
		);
		const plan = () => planPortableImport(target, archive, importer.profileId, choices);
		return { target, plan, meal, recipe };
	};
	const changed = { code: 'changed_since_plan' };

	test('a record of any kind that arrives meanwhile is never overwritten', async () => {
		const { target, plan } = await previewed();
		const preview = await plan();
		const kinds = [...preview.writes.keys()].filter((store) => store !== 'userAttributions');
		expect(kinds.toSorted()).toEqual([
			'foods',
			'householdAppliances',
			'mealCheckIns',
			'meals',
			'recipeVersions',
			'recipes',
			'userFoodPreferences'
		]);

		for (const store of kinds) {
			const row = preview.writes.get(store)![0]!;
			const id = String(row.id);
			const before = await target.table(store).get(id);
			await target.table(store).put({ ...row, conflictClocks: {}, revision: 9 });

			await expect(commitPortableImport(target, preview), store).rejects.toMatchObject(changed);

			expect(await target.table(store).get(id), store).toMatchObject({ revision: 9 });
			if (before) await target.table(store).put(before);
			else await target.table(store).delete(id);
		}
		// A housemate's setting for the same thing has an ID of its own.
		const preference = preview.writes.get('userFoodPreferences')![0]!;
		const theirs = { ...preference, conflictClocks: {}, id: uuidv7() };
		await target.table('userFoodPreferences').put(theirs);
		await expect(commitPortableImport(target, preview)).rejects.toMatchObject(changed);
		await target.table('userFoodPreferences').delete(theirs.id);

		await commitPortableImport(target, preview);
		await expect(target.recipes.count()).resolves.toBe(1);
	});

	test('a new version of a record someone chose to replace shows first, and the choice stays', async () => {
		const { target, plan, recipe } = await previewed();
		await commitPortableImport(target, await plan());
		await target.recipes.update(recipe.id, { title: 'My soup', revision: 2 });
		const archive = await collectPortableArchive(
			target,
			(await target.profiles.toArray())[0]!.profileId
		);
		await target.recipes.update(recipe.id, { title: 'Our soup', revision: 3 });
		const { profileId } = (await target.profiles.toArray())[0]!;
		const choices = bulkResolutions(
			(await planPortableImport(target, archive, profileId)).collisions,
			'replace'
		);
		const preview = await planPortableImport(target, archive, profileId, choices);
		await target.recipes.update(recipe.id, { title: 'Newest soup', revision: 4 });

		await expect(commitPortableImport(target, preview)).rejects.toMatchObject(changed);

		expect(await target.recipes.get(recipe.id)).toMatchObject({ title: 'Newest soup' });
		const next = await planPortableImport(target, archive, profileId, choices);
		expect(next.unresolvedCollisionIds).toEqual([]);
		await commitPortableImport(target, next);
		expect(await target.recipes.get(recipe.id)).toMatchObject({ title: 'My soup' });
	});

	test('the name someone has on this device stays', async () => {
		const { target, plan } = await previewed();
		await target.userAttributions.put({
			workosUserId: 'user_alice',
			displayName: 'Alice de Vries',
			profilePictureUrl: null
		});
		await commitPortableImport(target, await plan());
		expect(await target.userAttributions.get('user_alice')).toMatchObject({
			displayName: 'Alice de Vries'
		});
	});
});
