import 'fake-indexeddb/auto';

import { uuidv7 } from 'uuidv7';
import { describe, expect, test } from 'vitest';

import type { MaalDatabase } from '$lib/client/local/database.js';
import {
	detachHouseholdSnapshot,
	forkDetachedHouseholdSnapshot
} from '$lib/client/local/households.js';
import { removeProfileFromDevice } from '$lib/client/local/profiles.js';
import {
	listHouseholdMeals,
	planRecipeAsMeal,
	saveMealCheckIn,
	updateMealHeader
} from '$lib/client/meals/index.js';
import { exportRecoveryArchives } from '$lib/client/local/recovery-export.js';
import {
	bulkResolutions,
	commitPortableImport,
	decodePortableArchive,
	exportPortableArchive,
	planPortableImport
} from '$lib/client/portability/index.js';
import {
	commitImportedRecipeCandidate,
	permanentlyDeleteRecipe
} from '$lib/client/recipes/index.js';
import { readUnseenRejections } from '$lib/client/sync/rejections.js';
import { planRecipeFollowingMeal } from '$lib/domain/meals/recipe-following.js';
import { newestContentVersion, recipeVersion } from '$lib/domain/recipes/versions.js';
import { D1RemoteDomainPort } from '$lib/server/domain/remote-port.js';
import { candidateFromToolRecipe } from '$lib/server/mcp/builders.js';
import { readRecipeVersions } from '$lib/server/sync/recipe-versions.js';

import { MCP_TEST_DEVICE } from './mcp-test-helpers.js';
import {
	afterNextBatch,
	alice,
	beforeNextBatch,
	bob,
	d1,
	editRecipe,
	householdId,
	joinedAt,
	openDevice,
	pushMeal,
	pushVersions,
	saveRecipe,
	storedVersionIds,
	titles,
	type Device
} from './meal-recipe-test-helpers.js';

describe('recipe versions across devices', () => {
	test('another member resolves every meal to the same version and never gets the recipe', async () => {
		const aliceDevice = await openDevice(alice);
		const bobDevice = await openDevice(bob);
		const recipe = await saveRecipe(aliceDevice);
		const plan = (date: string) =>
			planRecipeAsMeal(aliceDevice.database, aliceDevice.context, recipe.id, { date });
		const past = await plan('2020-01-01');
		const future = await plan('2099-01-01');
		const cooked = await plan('2099-01-02');
		await aliceDevice.sync();
		await bobDevice.sync();
		await saveMealCheckIn(bobDevice.database, bobDevice.context, cooked.id, {
			status: 'cooked',
			verdict: 'repeat'
		});
		await bobDevice.sync();

		await editRecipe(aliceDevice, recipe.id, 'Changed soup');
		await aliceDevice.sync();
		await bobDevice.sync();

		const expected = new Map([
			[past.id, 'Sunday soup'],
			[future.id, 'Changed soup'],
			[cooked.id, 'Sunday soup']
		]);
		expect(await titles(aliceDevice.database)).toEqual(expected);
		expect(await titles(bobDevice.database)).toEqual(expected);
		// Bob receives the versions, never the recipe, so it stays out of his menu.
		await expect(bobDevice.database.recipes.get(recipe.id)).resolves.toBeUndefined();
		await expect(bobDevice.database.recipeVersions.count()).resolves.toBe(2);
	});

	test('a meal that reaches D1 before its recipe’s versions is retried, not stored without them', async () => {
		const aliceDevice = await openDevice(alice);
		const recipe = await saveRecipe(aliceDevice);
		const meal = await planRecipeAsMeal(aliceDevice.database, aliceDevice.context, recipe.id, {
			date: '2099-01-01'
		});

		await expect(
			pushMeal(alice.userId, await aliceDevice.database.meals.get(meal.id))
		).rejects.toMatchObject({ code: 'source_recipe_pending' });
		await expect(
			d1.prepare('SELECT 1 FROM meals WHERE id = ?').bind(meal.id).first()
		).resolves.toBeNull();

		await aliceDevice.sync();
		await expect(
			d1.prepare('SELECT followed_recipe_id FROM meals WHERE id = ?').bind(meal.id).first()
		).resolves.toEqual({ followed_recipe_id: recipe.id });
	});

	test('two members who copy the same meal converge on the first copy without a notice', async () => {
		const aliceDevice = await openDevice(alice);
		const bobDevice = await openDevice(bob);
		const recipe = await saveRecipe(aliceDevice);
		const meal = await planRecipeAsMeal(aliceDevice.database, aliceDevice.context, recipe.id, {
			date: '2099-01-01'
		});
		await aliceDevice.sync();
		await bobDevice.sync();
		const rename = (device: Device, title: string) =>
			updateMealHeader(device.database, device.context, meal.id, {
				title,
				description: null,
				cookTimeMinutes: null
			});

		// Alice copies the edited recipe; Bob, who has not seen the edit yet, copies the old one.
		await editRecipe(aliceDevice, recipe.id, 'Changed soup');
		await aliceDevice.sync();
		await rename(aliceDevice, 'Alice’s soup');
		await aliceDevice.sync();
		await rename(bobDevice, 'Bob’s soup');
		await bobDevice.sync();
		await aliceDevice.sync();

		for (const device of [aliceDevice, bobDevice]) {
			const [shown] = await listHouseholdMeals(device.database, householdId);
			// Bob's header edit applies; his copy reached Alice's and changed no content.
			expect(shown).toMatchObject({ id: meal.id, title: 'Bob’s soup' });
			expect(shown!.ingredients.map(({ originalText }) => originalText)).toEqual(['1 kg tomatoes']);
			await expect(readUnseenRejections(device.database)).resolves.toEqual([]);
		}
	});

	test('the newest version matches the recipe after concurrent edits from two devices', async () => {
		const phone = await openDevice(alice);
		const laptop = await openDevice(alice);
		const recipe = await saveRecipe(phone, '2026-01-01T10:00:00.000Z');
		const meal = await planRecipeAsMeal(phone.database, phone.context, recipe.id, {
			date: '2099-01-01'
		});
		await phone.sync();
		await laptop.sync();

		// The phone edits first while offline; the laptop edits later and syncs first, so the
		// phone's older edit wins the recipe by commit order.
		await editRecipe(phone, recipe.id, 'Phone soup', '2026-01-02T10:00:00.000Z');
		await editRecipe(laptop, recipe.id, 'Laptop soup', '2026-01-02T11:00:00.000Z');
		await laptop.sync();
		await phone.sync();
		await laptop.sync();

		await expect(laptop.database.recipes.get(recipe.id)).resolves.toMatchObject({
			title: 'Phone soup'
		});
		expect(await titles(phone.database)).toEqual(new Map([[meal.id, 'Phone soup']]));
		expect(await titles(laptop.database)).toEqual(new Map([[meal.id, 'Phone soup']]));
	});

	test('an edit that lands while the Worker matches an older winning edit leaves the newest version matching', async () => {
		const tablet = await openDevice(alice);
		const laptop = await openDevice(alice);
		const recipe = await saveRecipe(tablet, '2026-01-01T10:00:00.000Z');
		await tablet.sync();
		await laptop.sync();
		await editRecipe(laptop, recipe.id, 'Laptop soup', '2026-01-03T10:00:00.000Z');
		await laptop.sync();
		await tablet.sync();
		await editRecipe(tablet, recipe.id, 'Newer concurrent edit', '2026-01-04T10:00:00.000Z');
		const storedTitle = async () =>
			(
				await d1
					.prepare('SELECT title FROM recipes WHERE id = ?')
					.bind(recipe.id)
					.first<{ title: string }>()
			)?.title;

		// The phone's older edit wins by commit order, so the Worker adds a version matching it in the
		// recipe's batch. The tablet's newer edit commits just before that batch, after the phone's
		// version reached D1.
		const phone = await openDevice(
			alice,
			undefined,
			beforeNextBatch(
				() => tablet.sync(),
				async () =>
					(await readRecipeVersions(d1, [recipe.id])).some(
						(version) => version.recipe?.title === 'Older winning edit'
					)
			)
		);
		await phone.sync();
		await editRecipe(phone, recipe.id, 'Older winning edit', '2026-01-02T10:00:00.000Z');
		await phone.sync();

		const versions = await readRecipeVersions(d1, [recipe.id]);
		expect(versions.map((version) => version.recipe?.title)).toContain('Newer concurrent edit');
		expect(newestContentVersion(versions)?.recipe.title).toBe(await storedTitle());
	});

	test('an older edit that wins by commit order is versioned even when its batch response is lost', async () => {
		const phone = await openDevice(alice);
		const laptop = await openDevice(alice);
		const recipe = await saveRecipe(phone, '2026-01-01T10:00:00.000Z');
		const meal = await planRecipeAsMeal(phone.database, phone.context, recipe.id, {
			date: '2099-01-01'
		});
		await phone.sync();
		await laptop.sync();
		await editRecipe(phone, recipe.id, 'Phone soup', '2026-01-02T10:00:00.000Z');
		await editRecipe(laptop, recipe.id, 'Laptop soup', '2026-01-02T11:00:00.000Z');
		await laptop.sync();

		// The phone's recipe batch commits, then its response is lost, so the push replays the receipt.
		const lostResponse = afterNextBatch(
			async () => {
				throw new Error('batch committed, then the response was lost');
			},
			async () =>
				(
					await d1
						.prepare('SELECT title FROM recipes WHERE id = ?')
						.bind(recipe.id)
						.first<{ title: string }>()
				)?.title === 'Phone soup'
		);
		await (await openDevice(alice, phone.database, lostResponse)).syncUser();

		expect(newestContentVersion(await readRecipeVersions(d1, [recipe.id]))?.recipe.title).toBe(
			'Phone soup'
		);
		await laptop.sync();
		expect(await titles(laptop.database)).toEqual(new Map([[meal.id, 'Phone soup']]));
	});
});

describe('recipe writes from MCP tools', () => {
	test('an earlier-started request that commits last leaves the newest version matching the recipe', async () => {
		const aliceDevice = await openDevice(alice);
		const recipe = await saveRecipe(aliceDevice, '2026-01-01T10:00:00.000Z');
		await aliceDevice.sync();
		const write = (port: D1RemoteDomainPort, title: string) =>
			port.writeUserRecipe({
				actorUserId: alice.userId,
				aggregate: { ...recipe, title },
				conflictGroups: ['header'],
				operation: 'upsert'
			});
		// Request B starts later and commits its recipe and version completely while request A waits
		// just before its recipe batch; A then wins the recipe by commit order.
		const laterRequest = async () => {
			await new Promise((resolve) => setTimeout(resolve, 5));
			await write(new D1RemoteDomainPort(d1, MCP_TEST_DEVICE), 'Later request');
		};
		await write(
			new D1RemoteDomainPort(beforeNextBatch(laterRequest), MCP_TEST_DEVICE),
			'Last committed request'
		);

		await expect(
			d1.prepare('SELECT title FROM recipes WHERE id = ?').bind(recipe.id).first()
		).resolves.toEqual({ title: 'Last committed request' });
		expect(newestContentVersion(await readRecipeVersions(d1, [recipe.id]))?.recipe.title).toBe(
			'Last committed request'
		);
	});

	test('an edit whose batch response is lost still commits its version', async () => {
		const aliceDevice = await openDevice(alice);
		const recipe = await saveRecipe(aliceDevice);
		await aliceDevice.sync();
		const lostResponse = afterNextBatch(async () => {
			throw new Error('batch committed, then the response was lost');
		});

		await expect(
			new D1RemoteDomainPort(lostResponse, MCP_TEST_DEVICE).writeUserRecipe({
				actorUserId: alice.userId,
				aggregate: { ...recipe, title: 'Acknowledged edit' },
				conflictGroups: ['header'],
				operation: 'upsert'
			})
		).resolves.toMatchObject({ title: 'Acknowledged edit' });
		expect(newestContentVersion(await readRecipeVersions(d1, [recipe.id]))?.recipe.title).toBe(
			'Acknowledged edit'
		);
	});

	test('a meal planned before a deletion keeps its content when an edit revives the recipe at once', async () => {
		const aliceDevice = await openDevice(alice);
		const recipe = await saveRecipe(aliceDevice, '2026-01-01T10:00:00.000Z');
		const meal = await planRecipeAsMeal(aliceDevice.database, aliceDevice.context, recipe.id, {
			date: '2099-01-01'
		});
		await aliceDevice.sync();
		const deletedAt = new Date().toISOString() as `${string}Z`;
		// A recent edit from another request revives the recipe as soon as the deletion commits.
		const revive = () =>
			new D1RemoteDomainPort(d1, MCP_TEST_DEVICE).writeUserRecipe({
				actorUserId: alice.userId,
				aggregate: { ...recipe, title: 'Restored edit' },
				conflictGroups: ['header'],
				operation: 'upsert'
			});

		await new D1RemoteDomainPort(afterNextBatch(revive), MCP_TEST_DEVICE).writeUserRecipe({
			actorUserId: alice.userId,
			aggregate: { ...recipe, deletedAt, updatedAt: deletedAt },
			conflictGroups: ['deletion'],
			operation: 'delete'
		});

		await expect(
			d1.prepare('SELECT title, deleted_at FROM recipes WHERE id = ?').bind(recipe.id).first()
		).resolves.toEqual({ title: 'Restored edit', deleted_at: null });
		await expect(
			new D1RemoteDomainPort(d1, MCP_TEST_DEVICE).getHouseholdMeal(householdId, meal.id)
		).resolves.toMatchObject({ title: 'Sunday soup' });
	});
});

describe('purging a recipe', () => {
	test('removes its versions only while no meal or check-in references it', async () => {
		const aliceDevice = await openDevice(alice);
		const planned = await saveRecipe(aliceDevice);
		const unplanned = await saveRecipe(aliceDevice);
		const meal = await planRecipeAsMeal(aliceDevice.database, aliceDevice.context, planned.id, {
			date: '2099-01-01'
		});
		await aliceDevice.sync();

		for (const { id } of [planned, unplanned]) {
			await permanentlyDeleteRecipe(aliceDevice.database, aliceDevice.recipeContext(), id);
		}
		await aliceDevice.sync();

		await expect(storedVersionIds(unplanned.id)).resolves.toEqual([]);
		// The device keeps only the deletion marker it uploaded; the recipe's content is gone.
		await expect(
			aliceDevice.database.recipeVersions
				.where('recipeId')
				.equals(unplanned.id)
				.filter(({ recipe }) => recipe !== null)
				.count()
		).resolves.toBe(0);
		await expect(storedVersionIds(planned.id)).resolves.not.toEqual([]);
		const bobDevice = await openDevice(bob);
		await bobDevice.sync();
		expect(await titles(bobDevice.database)).toEqual(new Map([[meal.id, 'Sunday soup']]));
	});

	test('from a device without the meals, still uploads its deletion marker for the meals elsewhere', async () => {
		const phone = await openDevice(alice);
		const recipe = await saveRecipe(phone);
		const meal = await planRecipeAsMeal(phone.database, phone.context, recipe.id, {
			date: '2099-01-01'
		});
		await phone.sync();
		// The laptop syncs Alice's recipes but has not loaded the household's meals.
		const laptop = await openDevice(alice);
		await laptop.syncUser();
		await permanentlyDeleteRecipe(laptop.database, laptop.recipeContext(), recipe.id);
		await laptop.syncUser();

		// A recent edit from the phone revives the recipe (spec §8.5).
		await editRecipe(phone, recipe.id, 'Revived edit');
		await phone.sync();

		const bobDevice = await openDevice(bob);
		await bobDevice.sync();
		expect(await titles(bobDevice.database)).toEqual(new Map([[meal.id, 'Sunday soup']]));
	});

	test('keeps the versions when a meal following the recipe commits just before the purge', async () => {
		const aliceDevice = await openDevice(alice);
		const recipe = await saveRecipe(aliceDevice);
		await aliceDevice.sync();
		const meal = await planRecipeAsMeal(aliceDevice.database, aliceDevice.context, recipe.id, {
			date: '2099-01-01'
		});
		const stored = await aliceDevice.database.meals.get(meal.id);
		await aliceDevice.database.meals.delete(meal.id);
		await aliceDevice.database.outbox.where('aggregateId').equals(meal.id).delete();
		await permanentlyDeleteRecipe(aliceDevice.database, aliceDevice.recipeContext(), recipe.id);
		// The meal reaches D1 just before the purge's batch, after the device decided to purge.
		const purgeBatch = beforeNextBatch(() => pushMeal(alice.userId, stored));
		const purging = await openDevice(alice, aliceDevice.database, purgeBatch);
		await purging.syncUser();

		await expect(
			d1.prepare('SELECT 1 FROM recipes WHERE id = ?').bind(recipe.id).first()
		).resolves.toBeNull();
		await expect(storedVersionIds(recipe.id)).resolves.not.toEqual([]);
	});
});

describe('who can follow and version a recipe', () => {
	test('a member cannot follow or version another member’s private recipe, and learns nothing', async () => {
		const aliceDevice = await openDevice(alice);
		const bobDevice = await openDevice(bob);
		const recipe = await saveRecipe(aliceDevice);
		await editRecipe(aliceDevice, recipe.id, 'Secret soup');
		await aliceDevice.sync();
		const now = new Date().toISOString();

		await expect(
			pushMeal(
				bob.userId,
				planRecipeFollowingMeal({ recipe, householdId, mealId: uuidv7(), occurredAt: now })
			)
		).resolves.toMatchObject({ status: 'rejected', errorCode: 'recipe_not_shared' });
		// Nor can Bob add a version that would change what Alice's meals show.
		const forged = recipeVersion({
			id: uuidv7(),
			recipeId: recipe.id,
			ownerUserId: bob.userId,
			effectiveAt: now,
			recipe: { ...recipe, ownerUserId: bob.userId, title: 'Forged soup' }
		});
		await expect(pushVersions(bob.userId, [forged])).resolves.toMatchObject([
			{ status: 'rejected', errorCode: 'recipe_not_owned' }
		]);

		await bobDevice.sync();
		await expect(bobDevice.database.recipeVersions.count()).resolves.toBe(0);
		const household = await d1
			.prepare(`SELECT payload FROM sync_changes WHERE audience_kind = 'household'`)
			.all<{ payload: string }>();
		expect(JSON.stringify(household.results)).not.toContain('Secret soup');
		expect(await storedVersionIds(recipe.id)).toHaveLength(2);
	});

	test('a member may plan a recipe the household already receives', async () => {
		const aliceDevice = await openDevice(alice);
		const recipe = await saveRecipe(aliceDevice);
		await planRecipeAsMeal(aliceDevice.database, aliceDevice.context, recipe.id, {
			date: '2099-01-01'
		});
		await aliceDevice.sync();

		const bobsMeal = planRecipeFollowingMeal({
			recipe,
			householdId,
			mealId: uuidv7(),
			occurredAt: new Date().toISOString()
		});
		await expect(pushMeal(bob.userId, bobsMeal)).resolves.toMatchObject({ status: 'accepted' });
	});
});

describe('a recipe edit racing the first meal of it', () => {
	test.each([
		['the edit commits between the meal’s reads and its write', 'meal-first'],
		['the meal commits between the edit’s reads and its write', 'edit-first']
	] as const)('the household gets the edit when %s', async (_name, order) => {
		const aliceDevice = await openDevice(alice);
		const bobDevice = await openDevice(bob);
		const recipe = await saveRecipe(aliceDevice);
		await aliceDevice.sync();
		const meal = await planRecipeAsMeal(aliceDevice.database, aliceDevice.context, recipe.id, {
			date: '2099-01-01'
		});
		await editRecipe(aliceDevice, recipe.id, 'Changed soup');
		const edit = (await aliceDevice.database.recipeVersions.toArray()).find(
			(version) => (version.recipe as { title: string }).title === 'Changed soup'
		)!;
		const pushEdit = (database?: D1Database) => pushVersions(alice.userId, [edit], database);
		const pushPlan = async (database?: D1Database) =>
			pushMeal(alice.userId, await aliceDevice.database.meals.get(meal.id), undefined, database);

		if (order === 'meal-first') await pushPlan(beforeNextBatch(pushEdit));
		else await pushEdit(beforeNextBatch(pushPlan));
		await bobDevice.sync();

		expect(await titles(bobDevice.database)).toEqual(new Map([[meal.id, 'Changed soup']]));
	});
});

/** The household row a device holds, which an export needs. */
const familyKitchen = {
	householdId,
	name: 'Family kitchen',
	locale: 'en-US',
	timezone: null,
	weekStartsOn: 1,
	defaultPlannedYield: 4,
	preferredDinnerTime: '18:00',
	stalenessThresholdMinutes: 180,
	createdByUserId: alice.userId,
	deletionState: 'active',
	localOnly: false,
	schemaVersion: 1,
	revision: 1,
	createdAt: joinedAt,
	updatedAt: joinedAt,
	deletedAt: null,
	conflictClocks: {}
} as const;

describe('archives and shared devices', () => {
	test('export and import round-trip a following meal, its versions, and its pin', async () => {
		const aliceDevice = await openDevice(alice);
		const recipe = await saveRecipe(aliceDevice);
		const meal = await planRecipeAsMeal(aliceDevice.database, aliceDevice.context, recipe.id, {
			date: '2099-01-01'
		});
		await saveMealCheckIn(aliceDevice.database, aliceDevice.context, meal.id, {
			status: 'cooked',
			verdict: 'repeat'
		});
		await editRecipe(aliceDevice, recipe.id, 'Changed soup');
		await aliceDevice.database.households.put(familyKitchen);
		const archive = await decodePortableArchive(
			await exportPortableArchive(aliceDevice.database, alice.profileId)
		);

		const restored = await openDevice(alice);
		await restored.database.households.put(
			(await aliceDevice.database.households.get(householdId))!
		);
		await commitPortableImport(
			restored.database,
			await planPortableImport(restored.database, archive, alice.profileId)
		);

		// The meal still follows its recipe and shows the version its check-in pinned.
		expect(await titles(restored.database)).toEqual(new Map([[meal.id, 'Sunday soup']]));
		await expect(restored.database.recipeVersions.count()).resolves.toBe(2);
		await expect(restored.database.meals.get(meal.id)).resolves.toMatchObject({
			followsRecipe: true
		});
	});

	test('a checked-in meal of another member’s recipe, copied by an edit, exports without its pin', async () => {
		const aliceDevice = await openDevice(alice);
		const bobDevice = await openDevice(bob);
		const recipe = await saveRecipe(bobDevice);
		const meal = await planRecipeAsMeal(bobDevice.database, bobDevice.context, recipe.id, {
			date: '2099-01-01'
		});
		await bobDevice.sync();
		await aliceDevice.sync();
		const { checkIn } = await saveMealCheckIn(aliceDevice.database, aliceDevice.context, meal.id, {
			status: 'cooked',
			verdict: 'repeat'
		});
		await updateMealHeader(aliceDevice.database, aliceDevice.context, meal.id, {
			title: 'Alice’s soup',
			description: null,
			cookTimeMinutes: null
		});
		await aliceDevice.database.households.put(familyKitchen);
		const archive = await decodePortableArchive(
			await exportPortableArchive(aliceDevice.database, alice.profileId)
		);

		const restored = await openDevice(alice);
		await restored.database.households.put(
			(await aliceDevice.database.households.get(householdId))!
		);
		await commitPortableImport(
			restored.database,
			await planPortableImport(restored.database, archive, alice.profileId)
		);

		expect(await titles(restored.database)).toEqual(new Map([[meal.id, 'Alice’s soup']]));
		await expect(restored.database.mealCheckIns.get(checkIn.id)).resolves.toMatchObject({
			verdict: 'repeat',
			recipeVersionId: null
		});
	});

	test('a recovery export keeps another member’s following meal as the copy it shows', async () => {
		const aliceDevice = await openDevice(alice);
		const bobDevice = await openDevice(bob);
		const recipe = await saveRecipe(bobDevice);
		const meal = await planRecipeAsMeal(bobDevice.database, bobDevice.context, recipe.id, {
			date: '2099-01-01'
		});
		await bobDevice.sync();
		await aliceDevice.sync();
		await aliceDevice.database.households.put(familyKitchen);

		const recovery = await exportRecoveryArchives(aliceDevice.database);
		const archive = await decodePortableArchive(
			recovery.archives.find(({ workosUserId }) => workosUserId === alice.userId)!.blob
		);
		// Bob's recipe and versions stay out; the meal holds the content it showed.
		expect(archive.recipeVersions).toBeUndefined();
		const restored = await openDevice(alice);
		await restored.database.households.put(familyKitchen);
		await commitPortableImport(
			restored.database,
			await planPortableImport(restored.database, archive, alice.profileId)
		);

		expect(await titles(restored.database)).toEqual(new Map([[meal.id, 'Sunday soup']]));
	});

	test('a meal of a purged recipe restores from an export as the copy it shows', async () => {
		const aliceDevice = await openDevice(alice);
		await aliceDevice.database.households.put(familyKitchen);
		const recipe = await saveRecipe(aliceDevice);
		const meal = await planRecipeAsMeal(aliceDevice.database, aliceDevice.context, recipe.id, {
			date: '2099-01-01'
		});
		await permanentlyDeleteRecipe(aliceDevice.database, aliceDevice.recipeContext(), recipe.id);
		const archive = await decodePortableArchive(
			await exportPortableArchive(aliceDevice.database, alice.profileId)
		);

		const restored = await openDevice(alice);
		await restored.database.households.put(familyKitchen);
		await commitPortableImport(
			restored.database,
			await planPortableImport(restored.database, archive, alice.profileId)
		);

		expect(await titles(restored.database)).toEqual(new Map([[meal.id, 'Sunday soup']]));
	});

	test('a fork holds no recipes, so a meal still following one forks as the copy it shows', async () => {
		const device = await openDevice(alice);
		await device.database.households.put(familyKitchen);
		const recipe = await saveRecipe(device);
		const meal = await planRecipeAsMeal(device.database, device.context, recipe.id, {
			date: '2099-01-01'
		});
		const { checkIn } = await saveMealCheckIn(device.database, device.context, meal.id, {
			status: 'cooked',
			verdict: 'repeat'
		});
		// A snapshot whose meal still follows its recipe: its version was not here when it detached.
		await device.database.memberships.update(`membership_${alice.userId}`, {
			status: 'detached',
			detachedAt: joinedAt
		});

		const fork = await forkDetachedHouseholdSnapshot(device.database, {
			profileId: alice.profileId,
			householdId
		});

		const forked = await device.database.meals
			.where('householdId')
			.equals(fork.householdId)
			.toArray();
		expect(forked).toMatchObject([{ title: 'Sunday soup' }]);
		expect(forked[0]).not.toHaveProperty('followsRecipe', true);
		const forkedCheckIns = await device.database.mealCheckIns
			.filter(({ id }) => id !== checkIn.id && id !== undefined)
			.toArray();
		expect(forkedCheckIns).toMatchObject([{ verdict: 'repeat', recipeVersionId: null }]);
	});

	test('importing with Keep local leaves a kept recipe’s meals on the local content', async () => {
		const device = await openDevice(alice);
		await device.database.households.put(familyKitchen);
		const recipe = await saveRecipe(device);
		const meal = await planRecipeAsMeal(device.database, device.context, recipe.id, {
			date: '2099-01-01'
		});
		const exportArchive = async () =>
			decodePortableArchive(await exportPortableArchive(device.database, alice.profileId));
		const before = await exportArchive();
		await editRecipe(device, recipe.id, 'Archived replacement');
		const after = await exportArchive();
		const local = await openDevice(alice);
		await local.database.households.put(familyKitchen);
		await commitPortableImport(
			local.database,
			await planPortableImport(local.database, before, alice.profileId)
		);

		const draft = await planPortableImport(local.database, after, alice.profileId);
		await commitPortableImport(
			local.database,
			await planPortableImport(
				local.database,
				after,
				alice.profileId,
				bulkResolutions(draft.collisions, 'keep-local')
			)
		);

		await expect(local.database.recipes.get(recipe.id)).resolves.toMatchObject({
			title: 'Sunday soup'
		});
		expect(await titles(local.database)).toEqual(new Map([[meal.id, 'Sunday soup']]));
	});

	test('on a shared device, a departed owner’s later edits stay out of the household', async () => {
		const on = (date: string) => `${date}T10:00:00.000Z` as `${string}Z`;
		// Free use: Alice and Bob share one database, and Bob stays in the household.
		const device = await openDevice(alice);
		await openDevice(bob, device.database);
		const recipe = await saveRecipe(device, on('2026-08-21'));
		const meal = await planRecipeAsMeal(
			device.database,
			{ ...device.context, occurredAt: on('2026-08-22') },
			recipe.id,
			{ date: '2099-01-01' }
		);
		await detachHouseholdSnapshot(device.database, {
			profileId: alice.profileId,
			householdId,
			denialCode: 'membership_revoked',
			detachedAt: on('2026-08-23')
		});

		await editRecipe(device, recipe.id, 'Private after leaving', on('2026-08-24'));

		expect(await titles(device.database)).toEqual(new Map([[meal.id, 'Sunday soup']]));
	});

	test('a detached snapshot copies its meals on detach, and a fork or export keeps them', async () => {
		const on = (date: string) => `${date}T10:00:00.000Z` as `${string}Z`;
		const device = await openDevice(alice);
		await device.database.households.put(familyKitchen);
		const recipe = await saveRecipe(device, on('2026-08-21'));
		const meal = await planRecipeAsMeal(
			device.database,
			{ ...device.context, occurredAt: on('2026-08-22') },
			recipe.id,
			{ date: '2099-01-01' }
		);
		const pending = await device.database.outbox.count();
		await detachHouseholdSnapshot(device.database, {
			profileId: alice.profileId,
			householdId,
			denialCode: 'membership_revoked',
			detachedAt: on('2026-08-23')
		});
		// Copied locally only: a snapshot never uploads.
		await expect(device.database.meals.get(meal.id)).resolves.toMatchObject({
			title: 'Sunday soup'
		});
		await expect(device.database.outbox.count()).resolves.toBe(pending);
		await editRecipe(device, recipe.id, 'Private after leaving', on('2026-08-24'));
		const titlesIn = async (database: MaalDatabase, id: string) =>
			(await listHouseholdMeals(database, id)).map(({ title }) => title);
		expect(await titlesIn(device.database, householdId)).toEqual(['Sunday soup']);
		const archive = await decodePortableArchive(
			await exportPortableArchive(device.database, alice.profileId)
		);

		const fork = await forkDetachedHouseholdSnapshot(device.database, {
			profileId: alice.profileId,
			householdId
		});
		expect(await titlesIn(device.database, fork.householdId)).toEqual(['Sunday soup']);

		// A fresh device without the original household restores it as a new local household.
		const restored = await openDevice(alice);
		await restored.database.memberships.clear();
		await commitPortableImport(
			restored.database,
			await planPortableImport(restored.database, archive, alice.profileId)
		);
		const [restoredMeal] = await restored.database.meals.toArray();
		expect(await titlesIn(restored.database, restoredMeal!.householdId as string)).toEqual([
			'Sunday soup'
		]);
	});

	test('removing a profile keeps the versions that the remaining household’s meals follow', async () => {
		const device = await openDevice(alice);
		await openDevice(bob, device.database);
		// Free use: nothing reaches D1, so this device holds the only copy.
		const followed = await saveRecipe(device);
		const unplanned = await commitImportedRecipeCandidate(
			device.database,
			device.recipeContext(),
			candidateFromToolRecipe({ title: 'Private soup' })
		);
		const meal = await planRecipeAsMeal(device.database, device.context, followed.id, {
			date: '2099-01-01'
		});

		const removed = await removeProfileFromDevice(device.database, alice.profileId);

		expect(removed.retainedHouseholdIds).toEqual([householdId]);
		expect(await titles(device.database)).toEqual(new Map([[meal.id, 'Sunday soup']]));
		await expect(device.database.recipes.count()).resolves.toBe(0);
		await expect(
			device.database.recipeVersions.where('recipeId').equals(unplanned.id).count()
		).resolves.toBe(0);
	});
});
