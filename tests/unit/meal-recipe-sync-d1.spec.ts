import 'fake-indexeddb/auto';

import { uuidv7 } from 'uuidv7';
import { describe, expect, test, vi } from 'vitest';

import { finalizeProfileSignOut } from '$lib/client/local/profiles.js';
import type { OutboxRecord } from '$lib/client/local/records.js';
import {
	deleteMeal,
	planRecipeAsMeal,
	saveMealCheckIn,
	setMealStatus,
	updateMealHeader
} from '$lib/client/meals/index.js';
import {
	commitPortableImport,
	decodePortableArchive,
	exportPortableArchive,
	planPortableImport
} from '$lib/client/portability/index.js';
import { applyHouseholdBootstrap } from '$lib/client/sync/household-apply.js';
import { readUnseenRejections } from '$lib/client/sync/rejections.js';
import { upsertTaxonomyRecord } from '$lib/client/taxonomy/commands.js';
import { CURRENT_SCHEMA_VERSION } from '$lib/domain/contracts/versions.js';
import { copyRecipeIntoMeal, planRecipeFollowingMeal } from '$lib/domain/meals/recipe-following.js';
import type { RecipeAggregate } from '$lib/domain/recipes/schema.js';
import { BillingRepository, purgeExpiredHouseholds } from '$lib/server/billing/index.js';
import { D1RemoteDomainPort } from '$lib/server/domain/remote-port.js';
import { MAAL_API_SCOPES, tools, type McpContext } from '$lib/server/mcp/index.js';
import { newMemberCatalogStatements } from '$lib/server/sync/catalog.js';
import {
	D1HouseholdSyncRepository,
	D1UserSyncRepository,
	bootstrapHouseholdSync,
	pushHouseholdSync,
	pushUserSync
} from '$lib/server/sync/index.js';

import { MCP_TEST_DEVICE } from './mcp-test-helpers.js';
import {
	afterNextBatch,
	alice,
	beforeNextBatch,
	bob,
	d1,
	familyKitchen,
	householdId,
	joinedAt,
	openDevice,
	pushMeal,
	saveRecipe,
	titles,
	type Device
} from './meal-recipe-test-helpers.js';

describe('what outlives a purged household whose unit it used', () => {
	const mug = { unitId: 'mug', baseUnitId: 'mug' };
	const port = () => new D1RemoteDomainPort(d1, MCP_TEST_DEVICE);
	const writeRecipe = (recipe: RecipeAggregate, conflictGroups: [string, ...string[]]) =>
		port().writeUserRecipe({
			actorUserId: alice.userId,
			aggregate: recipe,
			conflictGroups,
			operation: recipe.deletedAt === null ? 'upsert' : 'delete'
		});
	const moveToBin = async (id: string) => {
		const recipe = (await port().getUserRecipe(alice.userId, id))!;
		const deletedAt = new Date().toISOString() as `${string}Z`;
		await writeRecipe({ ...recipe, deletedAt }, ['deletion']);
	};
	const purge = (database: D1Database = d1, householdLimit?: number, rowBatchSize?: number) =>
		purgeExpiredHouseholds({
			repository: new BillingRepository(database),
			householdLimit,
			rowBatchSize,
			stripe: {} as never,
			now: new Date().toISOString(),
			deleteWorkOSOrganization: async () => undefined
		});
	/** A household whose time to recover is over, with the foods and units that `catalog` inserts. */
	const storeExpiredHousehold = (...catalog: string[]) =>
		d1.batch([
			d1.prepare("INSERT INTO households (household_id, name) VALUES ('org_gone', 'Gone')"),
			d1.prepare(
				`INSERT INTO household_deletion_requests
				 (household_id, requester_user_id, state, refunded_amount_minor, requested_at, recoverable_until)
				 VALUES ('org_gone', '${alice.userId}', 'recoverable', 0, '2000-01-01T00:00:00.000Z',
				  '2000-02-01T00:00:00.000Z')`
			),
			...catalog.map((statement) => d1.prepare(statement))
		]);
	/** Alice's recipe, saved from a household that is about to go, with its unit in a line and a step. */
	const recipeWithMug = async () => {
		const device = await openDevice(alice);
		const { id } = await saveRecipe(device);
		await device.sync();
		await storeExpiredHousehold(
			`INSERT INTO units (id, base_unit_id, to_base_factor, source, household_id)
			 VALUES ('mug', 'mug', 1, 'community', 'org_gone')`
		);
		const stored = (await port().getUserRecipe(alice.userId, id))!;
		const recipe: RecipeAggregate = {
			...stored,
			savedFromHouseholdId: 'org_gone',
			ingredients: [{ ...stored.ingredients[0]!, ...mug }],
			instructionEvents: [
				{
					id: uuidv7(),
					recipeInstructionId: stored.instructions[0]!.id,
					kind: 'duration',
					appliance: null,
					sourceText: 'a mug',
					value: 1,
					baseValue: 1,
					...mug,
					confidence: 1,
					createdAt: stored.createdAt
				}
			]
		};
		await writeRecipe(recipe, ['header', 'ingredients', 'instructions']);
		return { device, recipe };
	};
	const heldRecipe = async (device: Device, id: string) =>
		(await device.database.recipes.get(id)) as unknown as RecipeAggregate;

	test.each(['in use', 'in the bin'] as const)(
		'a recipe %s and a meal keep their words, on every device',
		async (state) => {
			const { device, recipe } = await recipeWithMug();
			const meal = copyRecipeIntoMeal(
				planRecipeFollowingMeal({
					recipe,
					householdId,
					mealId: uuidv7(),
					occurredAt: new Date().toISOString()
				}),
				recipe
			);
			await expect(pushMeal(alice.userId, meal)).resolves.toMatchObject({ status: 'accepted' });
			if (state === 'in the bin') await moveToBin(recipe.id);
			await device.sync();
			expect((await heldRecipe(device, recipe.id)).instructionEvents).toHaveLength(1);

			await expect(purge()).resolves.toMatchObject({ purged: ['org_gone'] });

			const fresh = await openDevice(alice);
			for (const held of [device, fresh]) {
				await held.sync();
				const after = await heldRecipe(held, recipe.id);
				const planned = (await held.database.meals.get(meal.id)) as unknown as typeof meal;
				for (const record of [after, planned]) {
					expect(record.ingredients).toMatchObject([
						{
							originalText: recipe.ingredients[0]!.originalText,
							unitId: null,
							baseUnitId: null
						}
					]);
					expect(record.instructions).toMatchObject([{ text: recipe.instructions[0]!.text }]);
					expect(record.instructionEvents).toEqual([]);
				}
				expect(after.savedFromHouseholdId).toBeNull();
				expect(after.deletedAt === null).toBe(state === 'in use');
			}
			// It can still go to the bin and come back, which writes the whole recipe again.
			if (state === 'in use') await moveToBin(recipe.id);
			else {
				await writeRecipe({ ...(await heldRecipe(fresh, recipe.id)), deletedAt: null }, [
					'deletion'
				]);
			}
			await device.sync();
			expect((await heldRecipe(device, recipe.id)).deletedAt === null).toBe(state !== 'in use');
		}
	);

	test('an edit that lands during the purge stays', async () => {
		const { recipe } = await recipeWithMug();
		const claimed = async () =>
			(await d1
				.prepare("SELECT 1 FROM household_deletion_requests WHERE state = 'requested'")
				.first()) !== null;
		const editing = beforeNextBatch(async () => {
			const stored = (await port().getUserRecipe(alice.userId, recipe.id))!;
			await writeRecipe(
				{
					...stored,
					title: 'Tomato soup',
					ingredients: [{ ...stored.ingredients[0]!, originalText: '2 mugs of tomatoes' }]
				},
				['header', 'ingredients']
			);
		}, claimed);

		await expect(purge(editing)).resolves.toMatchObject({ purged: ['org_gone'] });

		await expect(port().getUserRecipe(alice.userId, recipe.id)).resolves.toMatchObject({
			title: 'Tomato soup',
			savedFromHouseholdId: null,
			ingredients: [{ originalText: '2 mugs of tomatoes', unitId: null }],
			instructionEvents: []
		});
	});

	test('a household waits for the next night when a recipe can’t be written', async () => {
		const { recipe } = await recipeWithMug();
		await d1
			.prepare(
				`CREATE TRIGGER broken BEFORE UPDATE ON recipes
				 BEGIN SELECT RAISE(ABORT, 'broken'); END`
			)
			.run();

		await expect(purge()).resolves.toMatchObject({ purged: [], pending: ['org_gone'] });
		await expect(d1.prepare("SELECT id FROM units WHERE id = 'mug'").first('id')).resolves.toBe(
			'mug'
		);
		await expect(port().getUserRecipe(alice.userId, recipe.id)).resolves.toMatchObject({
			ingredients: [mug]
		});

		await d1.prepare('DROP TRIGGER broken').run();
		await expect(purge()).resolves.toMatchObject({ purged: ['org_gone'] });
	});

	test('a device drops a link only when the purge took it, not when the server never had it', async () => {
		const { device, recipe } = await recipeWithMug();
		await device.sync();
		await expect(heldRecipe(device, recipe.id)).resolves.toMatchObject({ ingredients: [mug] });
		// Another device rewrote the lines without a link that it couldn't send.
		await writeRecipe(
			{ ...recipe, ingredients: [{ ...recipe.ingredients[0]!, unitId: null, baseUnitId: null }] },
			['ingredients']
		);
		await device.sync();
		await expect(heldRecipe(device, recipe.id)).resolves.toMatchObject({ ingredients: [mug] });

		// Another line has a food that only this device knows, from a household that doesn't sync.
		const [line] = recipe.ingredients;
		const other = {
			...line!,
			id: uuidv7(),
			lineIndex: 1,
			foodId: null,
			unitId: null,
			baseUnitId: null
		};
		await writeRecipe({ ...recipe, ingredients: [line!, other] }, ['ingredients']);
		await device.sync();
		await device.database.recipes.update(recipe.id, {
			ingredients: [line!, { ...other, foodId: 'crisp' }]
		});
		await purge();
		await device.sync();
		await expect(heldRecipe(device, recipe.id)).resolves.toMatchObject({
			ingredients: [{ unitId: null, baseUnitId: null }, { foodId: 'crisp' }]
		});
	});

	describe('a food someone can’t eat', () => {
		const crispRow = {
			status: 'in_review',
			source: 'community',
			submittedByUserId: null,
			householdId: 'org_gone',
			correctsId: null,
			defaultMeasureUnitId: null,
			defaultMeasureBaseUnitId: null,
			schemaVersion: 1,
			revision: 1,
			createdAt: joinedAt,
			updatedAt: joinedAt,
			deletedAt: null,
			conflictClocks: {}
		} as const;
		/** The household’s own food, on a device of its member Alice. */
		const holdCrisp = async ({ database }: Device) => {
			const membership = await database.memberships.get(`membership_${alice.userId}`);
			await database.memberships.put({
				...membership!,
				membershipId: `gone_${alice.userId}`,
				householdId: 'org_gone'
			});
			await database.foods.put({ ...crispRow, id: 'crisp', mergedIntoId: null });
			await database.foodAliases.put({
				...crispRow,
				id: 'crisp-name',
				foodId: 'crisp',
				alias: 'Peanut crisp',
				pluralAlias: null,
				locale: 'en',
				sourceDomain: null,
				defaultForLocale: true
			});
		};
		const storeCrisp = (...members: string[]) =>
			storeExpiredHousehold(
				"INSERT INTO foods (id, source, household_id) VALUES ('crisp', 'community', 'org_gone')",
				`INSERT INTO food_aliases (id, food_id, alias, locale, source, household_id)
				 VALUES ('crisp-name', 'crisp', 'Peanut crisp', 'en', 'community', 'org_gone')`,
				...members.map(
					(userId) =>
						`INSERT INTO household_memberships (membership_id, household_id, workos_user_id,
						  role_slug, permissions, status, workos_created_at, last_verified_at)
						 VALUES ('gone_${userId}', 'org_gone', '${userId}', 'member', '[]', 'active',
						  '${joinedAt}', '${joinedAt}')`
				)
			);
		const avoid = (device: Device, member: typeof alice, reason: string, id = uuidv7()) =>
			upsertTaxonomyRecord(
				{
					database: device.database,
					authSlotId: member.slot,
					originDeviceId: device.context.originDeviceId
				},
				'userFoodPreference',
				{ id, workosUserId: member.userId, foodId: 'crisp', preference: 'disallowed', reason }
			);
		/** Sends a preference that its device made under an ID of its own, without a name. */
		const note = (
			workosUserId: string,
			foodId: string,
			occurredAt = new Date().toISOString() as `${string}Z`,
			receivedAt: string = occurredAt,
			reason = 'Allergy'
		) => {
			const id = uuidv7();
			const originDeviceId = uuidv7();
			return new D1UserSyncRepository(d1).commit({
				actorUserId: workosUserId,
				deviceId: originDeviceId,
				mode: 'live',
				receivedAt,
				mutation: {
					schemaVersion: CURRENT_SCHEMA_VERSION,
					mutationId: uuidv7(),
					originDeviceId,
					entityKind: 'userFoodPreference',
					entityId: id,
					conflictGroups: ['row'],
					operation: 'upsert',
					occurredAt,
					aggregate: {
						id,
						workosUserId,
						foodId,
						preference: 'disallowed',
						reason,
						schemaVersion: 1,
						revision: 0,
						createdAt: occurredAt,
						updatedAt: occurredAt,
						deletedAt: null,
						conflictClocks: {}
					}
				}
			});
		};
		const avoided = async (userId: string, households: readonly string[] = []) =>
			(await port().getUserFoodProfile(userId, households)).userFoodPreferences;
		/** The first page of the household’s bootstrap for this person. */
		const firstPage = (userId: string) =>
			bootstrapHouseholdSync(
				new D1HouseholdSyncRepository(d1),
				householdId,
				{
					protocolVersion: 1,
					deviceId: uuidv7(),
					audience: { kind: 'household', id: householdId },
					afterEntityKey: null,
					limit: 100,
					manifest: []
				},
				userId
			);
		/** Everything D1 would ever tell a household, now or when someone joins it. */
		const toldToHouseholds = async () => {
			const { results } = await d1
				.prepare("SELECT payload FROM sync_changes WHERE audience_kind = 'household'")
				.all();
			return JSON.stringify([results, await firstPage(alice.userId), await firstPage(bob.userId)]);
		};

		test('stays known to that person alone, also when they changed it offline before', async () => {
			const phone = await openDevice(alice);
			const laptop = await openDevice(alice);
			await storeCrisp(alice.userId);
			await holdCrisp(phone);
			const { id } = await avoid(phone, alice, 'Allergy');
			await phone.sync();
			await laptop.sync();
			// An older app sends no name, and doesn’t know the food any more.
			await holdCrisp(laptop);
			await avoid(laptop, alice, 'Severe allergy', id);
			await laptop.database.userFoodPreferences.update(id, { foodName: undefined });

			await expect(purge()).resolves.toMatchObject({ purged: ['org_gone'] });
			await laptop.sync();
			await phone.sync();
			const fresh = await openDevice(alice);
			await fresh.sync();

			const known = { id, foodId: 'crisp', foodName: 'Peanut crisp', reason: 'Severe allergy' };
			await expect(avoided(alice.userId)).resolves.toMatchObject([known]);
			for (const { database } of [phone, laptop, fresh]) {
				await expect(database.userFoodPreferences.toArray()).resolves.toMatchObject([known]);
			}
			await expect(
				d1
					.prepare('SELECT COUNT(*) AS n FROM food_aliases a WHERE a.alias = ?')
					.bind('Peanut crisp')
					.first('n')
			).resolves.toBe(0);
			await expect(toldToHouseholds()).resolves.not.toContain('Peanut crisp');
			// What she would bring to a household she joins later.
			const joining = [{ membershipId: `membership_${alice.userId}`, householdId }];
			await expect(
				newMemberCatalogStatements(d1, alice.userId, joining, new Date().toISOString())
			).resolves.toEqual([]);
		});

		test('reaches D1 when it was first noted offline before the purge', async () => {
			const phone = await openDevice(alice);
			await storeCrisp(alice.userId);
			await holdCrisp(phone);
			await avoid(phone, alice, 'Allergy');

			await expect(purge()).resolves.toMatchObject({ purged: ['org_gone'] });
			await phone.sync();

			await expect(avoided(alice.userId)).resolves.toMatchObject([
				{ foodId: 'crisp', foodName: 'Peanut crisp', reason: 'Allergy' }
			]);
		});

		test('gets the name of its own food, and only while its person is in the household', async () => {
			await storeCrisp(alice.userId, bob.userId);
			const add = (household: string, id: string, alias: string) =>
				d1.batch([
					d1
						.prepare("INSERT INTO foods (id, source, household_id) VALUES (?, 'community', ?)")
						.bind(id, household),
					d1
						.prepare(
							`INSERT INTO food_aliases (id, food_id, alias, locale, source, household_id)
							 VALUES ('name of ' || ?1, ?1, ?2, 'en', 'community', ?3)`
						)
						.bind(id, alias, household)
				]);
			await d1.batch([
				d1.prepare("INSERT INTO households (household_id, name) VALUES ('org_other', 'Other')"),
				d1
					.prepare(
						`INSERT INTO household_memberships (membership_id, household_id, workos_user_id,
						  role_slug, permissions, status, workos_created_at, last_verified_at)
						 VALUES ('other_bob', 'org_other', ?, 'member', '[]', 'active', ?, ?)`
					)
					.bind(bob.userId, joinedAt, joinedAt)
			]);
			await add('org_gone', 'apple-mix', 'Apple mix');
			await add('org_gone', 'dip', 'Sesame dip');
			await add('org_other', 'bar', 'Cashew bar');
			await note(alice.userId, 'crisp');
			await note(alice.userId, 'dip');
			await note(bob.userId, 'dip');
			await note(bob.userId, 'bar');
			await d1
				.prepare(
					`UPDATE household_memberships SET status = 'revoked'
					 WHERE household_id = 'org_gone' AND workos_user_id = ?`
				)
				.bind(alice.userId)
				.run();
			// After Alice left. She can know the ID from a recipe that Bob shared with her.
			await add('org_gone', 'cake', 'Birthday cake');
			await d1.prepare("UPDATE food_aliases SET alias = 'Secret' WHERE food_id = 'crisp'").run();
			await note(alice.userId, 'cake');
			await note(alice.userId, 'crisp');

			await expect(purge()).resolves.toMatchObject({ purged: ['org_gone'] });

			const names = async (userId: string) =>
				Object.fromEntries(
					(await avoided(userId, ['org_other'])).map(({ foodId, foodName }) => [foodId, foodName])
				);
			await expect(names(alice.userId)).resolves.toEqual({
				crisp: 'Peanut crisp',
				dip: 'Sesame dip',
				cake: null
			});
			await expect(names(bob.userId)).resolves.toEqual({ dip: 'Sesame dip', bar: 'Cashew bar' });
		});

		test('is named to an agent only when it can access the household, or that is gone', async () => {
			await storeCrisp(alice.userId);
			const ask = async (tool: string, households: readonly string[], args = {}) =>
				JSON.stringify(
					await tools
						.find(({ name }) => name === tool)!
						.handler(
							{
								principal: {
									keyId: 'key',
									ownerUserId: alice.userId,
									scopes: MAAL_API_SCOPES,
									effectiveHouseholds: households.map((id) => ({
										householdId: id,
										householdName: id,
										membershipId: `${id} member`,
										roleSlug: 'member',
										permissions: ['recipes:read', 'recipes:write']
									})),
									authenticatedAt: joinedAt
								},
								domain: port()
							} as unknown as McpContext,
							args
						)
				);
			const crisp = { foodId: 'crisp', preference: 'disallowed', reason: 'Allergy' };

			// It can't note a food it may not see, and hears the same about one that doesn't exist.
			for (const foodId of ['crisp', 'made-up']) {
				await expect(
					ask('set_food_preference', [householdId], { ...crisp, foodId })
				).rejects.toMatchObject({ code: 'not_found', message: 'That food was not found.' });
			}
			await note(alice.userId, 'crisp');
			const written = await ask('set_food_preference', [householdId], crisp);
			expect(written).toContain('Allergy');
			expect(written).not.toContain('Peanut crisp');
			const read = await ask('get_food_profile', [householdId]);
			expect(read).toContain('Allergy');
			expect(read).not.toContain('Peanut crisp');
			const both = await ask('get_food_profile', [householdId, 'org_gone']);
			expect(both).toContain('Peanut crisp');

			await expect(purge()).resolves.toMatchObject({ purged: ['org_gone'] });
			await expect(ask('get_food_profile', [householdId])).resolves.toContain('Peanut crisp');
		});

		test('gets its name while the household is only half deleted', async () => {
			await storeCrisp(alice.userId);
			await d1
				.prepare("INSERT INTO meals (id, household_id, title) VALUES ('m', 'org_gone', 'Soup')")
				.run();
			// One row a night, and the meals go first.
			await expect(purge(d1, undefined, 1)).resolves.toMatchObject({ pending: ['org_gone'] });

			await note(alice.userId, 'crisp');

			await expect(purge()).resolves.toMatchObject({ purged: ['org_gone'] });
			await expect(avoided(alice.userId)).resolves.toMatchObject([{ foodName: 'Peanut crisp' }]);
		});

		test('takes a later change that another device made offline before the purge', async () => {
			await storeCrisp(alice.userId);
			// The first device’s clock runs two hours ahead.
			await note(alice.userId, 'crisp', '2026-02-01T14:00:00.000Z', '2026-02-01T12:00:00.000Z');
			await expect(purge()).resolves.toMatchObject({ purged: ['org_gone'] });

			const later = await note(
				alice.userId,
				'crisp',
				'2026-02-01T13:00:00.000Z',
				new Date().toISOString(),
				'Severe allergy'
			);

			expect(later).toMatchObject({ status: 'accepted' });
			await expect(avoided(alice.userId)).resolves.toMatchObject([
				{ foodName: 'Peanut crisp', reason: 'Severe allergy' }
			]);
		});

		test('can still be changed on a new device, which never had the food', async () => {
			const phone = await openDevice(alice);
			await storeCrisp(alice.userId);
			await holdCrisp(phone);
			const { id } = await avoid(phone, alice, 'Allergy');
			await phone.sync();
			await expect(purge()).resolves.toMatchObject({ purged: ['org_gone'] });
			const fresh = await openDevice(alice);
			await fresh.sync();

			await avoid(fresh, alice, 'Severe allergy', id);
			await fresh.sync();

			const changed = { id, foodId: 'crisp', foodName: 'Peanut crisp', reason: 'Severe allergy' };
			await expect(fresh.database.userFoodPreferences.toArray()).resolves.toMatchObject([changed]);
			await expect(avoided(alice.userId)).resolves.toMatchObject([changed]);
			// A new preference still needs its food.
			await expect(avoid(fresh, alice, 'Allergy')).rejects.toThrow('does not exist');
		});

		test('keeps its food when a new device is backed up and restored', async () => {
			const phone = await openDevice(alice);
			await storeCrisp(alice.userId);
			await holdCrisp(phone);
			await avoid(phone, alice, 'Allergy');
			await phone.sync();
			await expect(purge()).resolves.toMatchObject({ purged: ['org_gone'] });
			const fresh = await openDevice(alice);
			await fresh.sync();
			await applyHouseholdBootstrap(
				fresh.database,
				{ authSlotId: alice.slot, householdId },
				await firstPage(alice.userId)
			);
			await expect(fresh.database.foods.get('crisp')).resolves.toBeUndefined();
			await fresh.database.households.put(familyKitchen);
			const archive = await decodePortableArchive(
				await exportPortableArchive(fresh.database, alice.profileId)
			);

			const restored = await openDevice(alice);
			await restored.database.households.put(familyKitchen);
			await commitPortableImport(
				restored.database,
				await planPortableImport(restored.database, archive, alice.profileId)
			);

			await expect(restored.database.userFoodPreferences.toArray()).resolves.toMatchObject([
				{ foodId: 'crisp', foodName: 'Peanut crisp', reason: 'Allergy' }
			]);
		});

		test('is not named to someone else who uses the same device', async () => {
			const shared = await openDevice(alice);
			await storeCrisp(alice.userId);
			await holdCrisp(shared);
			const bobs = await openDevice(bob, shared.database);

			await avoid(bobs, bob, 'Allergy');
			await bobs.sync();

			await expect(
				d1.prepare('SELECT food_id, food_name, reason FROM user_food_preferences').all()
			).resolves.toMatchObject({
				results: [{ food_id: 'crisp', food_name: null, reason: 'Allergy' }]
			});
		});

		test('tells its name to nobody from outside the household', async () => {
			const phone = await openDevice(bob);
			await storeCrisp(alice.userId);
			// Bob knows only the ID, from a recipe.
			await phone.database.foods.put({ ...crispRow, id: 'crisp', mergedIntoId: null });
			await avoid(phone, bob, 'Allergy');
			await phone.sync();
			await expect(avoided(bob.userId)).resolves.toMatchObject([{ foodName: null }]);

			await expect(purge()).resolves.toMatchObject({ purged: ['org_gone'] });

			await expect(avoided(bob.userId)).resolves.toMatchObject([
				{ foodId: 'crisp', foodName: null, reason: 'Allergy' }
			]);
		});
	});

	test('a household that waits says why, and lets the others go first', async () => {
		await recipeWithMug();
		await d1.batch(
			[
				"INSERT INTO households (household_id, name) VALUES ('org_free', 'Free')",
				`INSERT INTO household_deletion_requests
				 (household_id, requester_user_id, state, refunded_amount_minor, requested_at, recoverable_until)
				 VALUES ('org_free', '${alice.userId}', 'recoverable', 0, '2000-01-02T00:00:00.000Z',
				  '2000-02-02T00:00:00.000Z')`,
				`CREATE TRIGGER broken BEFORE UPDATE ON recipes
				 BEGIN SELECT RAISE(ABORT, 'broken'); END`
			].map((statement) => d1.prepare(statement))
		);
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

		// One household a night, and the one that waits is the oldest.
		await expect(purge(d1, 1)).resolves.toMatchObject({ purged: [], pending: ['org_gone'] });
		expect(warn.mock.calls.map(([line]) => JSON.parse(String(line)))).toEqual([
			{
				event: 'household_purge_waits',
				householdId: 'org_gone',
				since: '2000-02-01T00:00:00.000Z',
				recipes: 1,
				meals: 0
			}
		]);
		await expect(purge(d1, 1)).resolves.toMatchObject({ purged: ['org_free'], pending: [] });
		await expect(purge(d1, 1)).resolves.toMatchObject({ purged: [], pending: ['org_gone'] });
		warn.mockRestore();
	});

	test('a household waits when an edit uses its unit again right after the cleanup', async () => {
		const { device, recipe } = await recipeWithMug();
		const claimed = async () =>
			(await d1
				.prepare("SELECT 1 FROM household_deletion_requests WHERE state = 'requested'")
				.first()) !== null;
		const editing = afterNextBatch(async () => {
			await writeRecipe({ ...recipe, title: 'By the mug' }, [
				'header',
				'ingredients',
				'instructions'
			]);
		}, claimed);

		await expect(purge(editing)).resolves.toMatchObject({ purged: [], pending: ['org_gone'] });
		const agree = async () => {
			const row = (await port().getUserRecipe(alice.userId, recipe.id))!;
			const payload = await d1
				.prepare(
					`SELECT payload FROM sync_changes WHERE audience_kind = 'user' AND entity_id = ?
					 ORDER BY seq DESC LIMIT 1`
				)
				.bind(recipe.id)
				.first<string>('payload');
			const logged = (JSON.parse(payload!) as { payload: { aggregate: RecipeAggregate } }).payload
				.aggregate;
			for (const { ingredients, instructionEvents, savedFromHouseholdId } of [row, logged]) {
				expect([
					ingredients.map(({ unitId }) => unitId),
					instructionEvents.map(({ unitId }) => unitId),
					savedFromHouseholdId
				]).toEqual([
					row.ingredients.map(({ unitId }) => unitId),
					row.instructionEvents.map(({ unitId }) => unitId),
					row.savedFromHouseholdId
				]);
			}
			return row;
		};
		await expect(agree()).resolves.toMatchObject({
			ingredients: [mug],
			instructionEvents: [mug],
			savedFromHouseholdId: 'org_gone'
		});

		await expect(purge()).resolves.toMatchObject({ purged: ['org_gone'] });
		await expect(agree()).resolves.toMatchObject({
			title: 'By the mug',
			ingredients: [{ unitId: null }],
			instructionEvents: [],
			savedFromHouseholdId: null
		});
		await device.sync();
		await expect(heldRecipe(device, recipe.id)).resolves.toMatchObject({
			title: 'By the mug',
			ingredients: [{ unitId: null }]
		});
	});
});

describe('one thing made on two devices while apart', () => {
	const minutesAgo = (minutes: number) =>
		new Date(Date.now() - minutes * 60_000).toISOString() as `${string}Z`;
	const twoDevices = async () => {
		const phone = await openDevice(alice);
		const laptop = await openDevice(alice);
		const recipe = await saveRecipe(phone, minutesAgo(1000));
		const planned = { ...phone.context, occurredAt: minutesAgo(1000) };
		const meal = await planRecipeAsMeal(phone.database, planned, recipe.id, {
			date: '2099-01-01'
		});
		await phone.sync();
		await laptop.sync();
		return { phone, laptop, recipe, meal };
	};
	const threeDevices = async () => {
		const two = await twoDevices();
		const tablet = await openDevice(alice);
		await tablet.sync();
		return { ...two, tablet };
	};
	const checkIn = (
		device: Device,
		mealId: string,
		minutes: number,
		status: 'cooked' | 'skipped',
		verdict: 'repeat' | 'avoid'
	) =>
		saveMealCheckIn(
			device.database,
			{ ...device.context, occurredAt: minutesAgo(minutes) },
			mealId,
			{ status, verdict }
		);
	const unsent = ({ database }: Device) =>
		database.outbox.filter(({ status }) => status === 'pending' || status === 'sending').count();
	/** Everything both devices and D1 hold of one meal’s check-in and status. */
	const expectEverywhere = async (
		held: readonly Device[],
		mealId: string,
		status: string,
		verdict: string
	) => {
		const { results } = await d1.prepare('SELECT id, verdict FROM meal_check_ins').all();
		expect(results).toMatchObject([{ verdict }]);
		await expect(
			d1.prepare('SELECT status FROM meals WHERE id = ?').bind(mealId).first('status')
		).resolves.toBe(status);
		for (const device of held) {
			await expect(device.database.mealCheckIns.toArray()).resolves.toMatchObject(results);
			await expect(device.database.meals.get(mealId)).resolves.toMatchObject({ status });
			await expect(unsent(device)).resolves.toBe(0);
		}
	};
	const stamped = (at: `${string}Z`) => ({
		id: uuidv7(),
		schemaVersion: 1 as const,
		revision: 1,
		createdAt: at,
		updatedAt: at,
		deletedAt: null,
		conflictClocks: { row: { occurredAt: at, originDeviceId: uuidv7(), mutationId: uuidv7() } }
	});
	const oven = (minutes: number, notes: string) => ({
		...stamped(minutesAgo(minutes)),
		householdId,
		appliance: 'oven' as const,
		available: true,
		notes
	});
	const unsentRow = (
		authSlotId: string,
		entry: ReturnType<typeof oven>,
		occurredAt: `${string}Z`
	): OutboxRecord => ({
		mutationId: uuidv7(),
		authSlotId,
		scopeKind: 'household',
		scopeId: householdId,
		status: 'pending',
		occurredAt,
		aggregateId: entry.id,
		entityKind: 'householdAppliance',
		conflictGroup: 'row',
		operation: 'upsert',
		originDeviceId: uuidv7(),
		payload: null,
		nextAttemptAt: joinedAt,
		attempts: 0
	});
	const pushOven = (
		entry: Omit<ReturnType<typeof oven>, 'appliance'> & { appliance: 'oven' | 'microwave' }
	) => pushMeal(alice.userId, entry, ['row'], d1, 'householdAppliance', entry.updatedAt);

	test.each([
		['later', 2, 'skipped', 'avoid', 0],
		['earlier', 8, 'cooked', 'repeat', 1]
	] as const)(
		'a check-in made %s on the device that syncs last, with the status it gave the meal',
		async (_name, laptopMinutes, status, verdict, notices) => {
			const { phone, laptop, recipe, meal } = await twoDevices();
			await checkIn(phone, meal.id, 5, 'cooked', 'repeat');
			await checkIn(laptop, meal.id, laptopMinutes, 'skipped', 'avoid');
			const next = await planRecipeAsMeal(laptop.database, laptop.context, recipe.id);

			await phone.sync();
			await laptop.sync();
			await phone.sync();

			await expectEverywhere([phone, laptop], meal.id, status, verdict);
			await expect(readUnseenRejections(laptop.database)).resolves.toHaveLength(notices);
			await expect(
				d1.prepare('SELECT 1 AS present FROM meals WHERE id = ?').bind(next.id).first()
			).resolves.toEqual({ present: 1 });
		}
	);

	test('a check-in that lost keeps what else the person did to the meal', async () => {
		const { phone, laptop, meal } = await twoDevices();
		await checkIn(phone, meal.id, 5, 'cooked', 'repeat');
		await checkIn(laptop, meal.id, 8, 'skipped', 'avoid');
		await updateMealHeader(laptop.database, laptop.context, meal.id, {
			title: 'Our soup',
			description: null,
			cookTimeMinutes: null
		});

		await phone.sync();
		await laptop.sync();
		await phone.sync();

		await expectEverywhere([phone, laptop], meal.id, 'cooked', 'repeat');
		expect((await titles(phone.database)).get(meal.id)).toBe('Our soup');
	});

	test('a check-in that merged tells nobody it was replaced when its answer got lost', async () => {
		const { phone, laptop, meal } = await twoDevices();
		await checkIn(phone, meal.id, 5, 'cooked', 'repeat');
		await checkIn(laptop, meal.id, 2, 'skipped', 'avoid');
		// The laptop first hears of the phone’s check-in as the merged one, which is its own.
		const racing = await openDevice(
			alice,
			laptop.database,
			beforeNextBatch(() => phone.syncHousehold())
		);

		await racing.syncHouseholdLosingAnswer();
		await phone.sync();

		await expectEverywhere([phone, laptop], meal.id, 'skipped', 'avoid');
		await expect(readUnseenRejections(laptop.database)).resolves.toEqual([]);
	});

	test('a check-in that lands between a pull and the push still merges by time', async () => {
		const { phone, laptop, meal } = await twoDevices();
		await checkIn(phone, meal.id, 5, 'cooked', 'repeat');
		await checkIn(laptop, meal.id, 8, 'skipped', 'avoid');
		// The laptop pulls nothing new, and the phone’s check-in lands before the laptop’s push.
		const racing = await openDevice(
			alice,
			laptop.database,
			beforeNextBatch(() => phone.syncHousehold())
		);

		await racing.syncHousehold();
		await laptop.sync();
		await phone.sync();

		await expectEverywhere([phone, laptop], meal.id, 'cooked', 'repeat');
	});

	test.each([
		'a newer one lands right after it',
		'its answer gets lost and a newer one lands',
		'an older app sends the status last'
	] as const)('an older check-in leaves the meal its status when %s', async (when) => {
		const { phone, laptop, tablet, meal } = await threeDevices();
		await checkIn(phone, meal.id, 5, 'cooked', 'repeat');
		await checkIn(laptop, meal.id, 8, 'skipped', 'avoid');
		if (when === 'a newer one lands right after it') {
			const landing = afterNextBatch(() => phone.syncHousehold());
			await (await openDevice(alice, laptop.database, landing)).syncHousehold();
		} else if (when === 'its answer gets lost and a newer one lands') {
			await laptop.syncHouseholdLosingAnswer(() => phone.syncHousehold());
		} else {
			await laptop.sync();
			await phone.sync();
			await expect(
				pushMeal(
					alice.userId,
					{ ...meal, status: 'skipped' },
					['status'],
					d1,
					'meal',
					minutesAgo(8)
				)
			).resolves.toMatchObject({ status: 'rejected', errorCode: 'historical_loser' });
		}

		for (const device of [tablet, laptop, phone]) await device.sync();

		await expectEverywhere([phone, laptop, tablet], meal.id, 'cooked', 'repeat');
	});

	test.each([
		['after', 2, 'planned', 0],
		['before', 8, 'cooked', 1]
	] as const)(
		'a status set on purpose %s someone checked in',
		async (_name, laptopMinutes, status, notices) => {
			const { phone, laptop, tablet, meal } = await threeDevices();
			await checkIn(phone, meal.id, 5, 'cooked', 'repeat');
			const context = { ...laptop.context, occurredAt: minutesAgo(laptopMinutes) };
			await setMealStatus(laptop.database, context, meal.id, 'planned');

			for (const device of [phone, laptop, tablet, phone]) await device.sync();

			await expectEverywhere([phone, laptop, tablet], meal.id, status, 'repeat');
			await expect(readUnseenRejections(laptop.database)).resolves.toHaveLength(notices);
		}
	);

	test('two changes of one known check-in keep the note and the status of the later one', async () => {
		const { phone, laptop, tablet, meal } = await threeDevices();
		await checkIn(tablet, meal.id, 30, 'cooked', 'avoid');
		for (const device of [tablet, phone, laptop]) await device.sync();
		await checkIn(phone, meal.id, 5, 'cooked', 'repeat');
		await checkIn(laptop, meal.id, 8, 'skipped', 'avoid');

		for (const device of [phone, laptop, tablet, phone]) await device.sync();

		await expectEverywhere([phone, laptop, tablet], meal.id, 'cooked', 'repeat');
		await expect(readUnseenRejections(laptop.database)).resolves.toHaveLength(1);
	});

	test('a device whose clock runs ahead doesn’t have the last word', async () => {
		const { phone, laptop, tablet, meal } = await threeDevices();
		await checkIn(phone, meal.id, -60, 'cooked', 'repeat');
		await phone.sync();
		// The tablet hasn’t seen that one, and the laptop has.
		await checkIn(tablet, meal.id, 0, 'skipped', 'avoid');
		for (const device of [tablet, phone, laptop]) await device.sync();
		await expectEverywhere([phone, laptop], meal.id, 'skipped', 'avoid');
		await checkIn(laptop, meal.id, 0, 'cooked', 'repeat');

		for (const device of [laptop, tablet, phone]) await device.sync();

		await expectEverywhere([phone, laptop, tablet], meal.id, 'cooked', 'repeat');
	});

	test('a deleted meal stays deleted after a change that took a later time', async () => {
		const { phone, laptop, tablet, meal } = await threeDevices();
		await checkIn(phone, meal.id, -60, 'cooked', 'repeat');
		await phone.sync();
		await laptop.sync();
		await setMealStatus(laptop.database, laptop.context, meal.id, 'planned');
		await deleteMeal(laptop.database, laptop.context, meal.id);

		for (const device of [laptop, tablet, phone]) await device.sync();

		await expect(
			d1
				.prepare('SELECT 1 AS present FROM meals WHERE id = ? AND deleted_at IS NULL')
				.bind(meal.id)
				.first()
		).resolves.toBeNull();
		for (const { database } of [phone, laptop, tablet]) {
			const held = await database.meals.get(meal.id);
			expect(held === undefined || held.deletedAt !== null).toBe(true);
			await expect(unsent({ database } as Device)).resolves.toBe(0);
		}
	});

	test.each(['one request', 'two requests'] as const)(
		'a check-in and its status from a fast clock stay together in %s',
		async (sent) => {
			const { phone, laptop, tablet, meal } = await threeDevices();
			await checkIn(phone, meal.id, -60, 'cooked', 'repeat');
			const between = async () => {
				await checkIn(laptop, meal.id, 0, 'skipped', 'avoid');
				await laptop.syncHousehold();
			};
			if (sent === 'one request') {
				const landing = afterNextBatch(between);
				await (await openDevice(alice, phone.database, landing)).syncHousehold();
			} else {
				const status = (await phone.database.outbox.toArray()).find(
					(row) => row.entityKind === 'meal' && row.status === 'pending'
				)!;
				await phone.database.outbox.update(status.mutationId, {
					nextAttemptAt: '2099-01-01T00:00:00.000Z'
				});
				await phone.syncHousehold();
				await between();
				await phone.database.outbox.update(status.mutationId, { nextAttemptAt: joinedAt });
				await phone.syncHousehold();
			}

			for (const device of [tablet, laptop, phone]) await device.sync();

			await expectEverywhere([phone, laptop, tablet], meal.id, 'skipped', 'avoid');
		}
	);

	test.each(['appliance', 'preference'] as const)(
		'the last of two changes to one %s in a request counts, also from a fast clock',
		async (kind) => {
			const isAppliance = kind === 'appliance';
			const now = new Date();
			const at = [-60, -61].map((minutes) => minutesAgo(minutes));
			const send = (id: string, times: readonly `${string}Z`[]) => {
				const originDeviceId = uuidv7();
				const mutations = times.map((time, index) => ({
					schemaVersion: CURRENT_SCHEMA_VERSION,
					mutationId: uuidv7(),
					originDeviceId,
					entityId: id,
					conflictGroups: ['row'] as [string],
					operation: 'upsert' as const,
					occurredAt: time,
					aggregate: {
						...stamped(time),
						id,
						...(isAppliance
							? { householdId, appliance: 'oven', available: true, notes: `change ${index}` }
							: {
									workosUserId: alice.userId,
									foodId: 'flour',
									preference: 'disallowed',
									reason: `change ${index}`
								})
					}
				}));
				const request = { protocolVersion: 1 as const, deviceId: originDeviceId, baseCursor: null };
				const household = {
					...request,
					audience: { kind: 'household', id: householdId },
					mutations: mutations.map((one) => ({
						...one,
						entityKind: 'householdAppliance' as const
					}))
				} as const;
				const user = {
					...request,
					audience: { kind: 'user', id: alice.userId },
					mutations: mutations.map((one) => ({
						...one,
						entityKind: 'userFoodPreference' as const
					}))
				} as const;
				const [households, users] = [
					new D1HouseholdSyncRepository(d1),
					new D1UserSyncRepository(d1)
				];
				return isAppliance
					? pushHouseholdSync(households, householdId, alice.userId, household, () => now)
					: pushUserSync(users, alice.userId, user, () => now);
			};
			await send(uuidv7(), [minutesAgo(30)]);

			const { receipts } = await send(uuidv7(), at);

			expect(receipts.map(({ status }) => status)).toEqual(['accepted', 'accepted']);
			// At the same time, the one of another device stays.
			await expect(send(uuidv7(), at.slice(0, 1))).resolves.toMatchObject({
				receipts: [{ status: 'rejected', errorCode: 'historical_loser' }]
			});
			await expect(
				d1
					.prepare(
						isAppliance
							? 'SELECT notes AS last FROM household_appliances'
							: 'SELECT reason AS last FROM user_food_preferences'
					)
					.all()
			).resolves.toMatchObject({ results: [{ last: 'change 1' }] });
		}
	);

	test('an appliance that becomes another one, and is added again, between two pulls', async () => {
		const { phone, laptop, tablet } = await threeDevices();
		const first = oven(30, 'from the phone');
		await pushOven(first);
		await tablet.sync();
		// The tablet edits the one it knows, and the laptop adds its own.
		await tablet.database.householdAppliances.update(first.id, { notes: 'from the tablet' });
		await tablet.database.outbox.add(unsentRow(alice.slot, first, minutesAgo(20)));
		await laptop.database.householdAppliances.put(oven(25, 'from the laptop'));
		await pushOven({ ...first, appliance: 'microwave', updatedAt: minutesAgo(15) });
		const second = oven(10, 'the new oven');
		await pushOven(second);

		for (const device of [laptop, tablet, phone]) await device.sync();

		for (const device of [phone, laptop, tablet]) {
			const held = await device.database.householdAppliances.toArray();
			expect(held.toSorted((left, right) => left.id.localeCompare(right.id))).toMatchObject([
				{ id: first.id, appliance: 'microwave', notes: 'from the phone' },
				{ id: second.id, appliance: 'oven', notes: 'the new oven' }
			]);
			await expect(unsent(device)).resolves.toBe(0);
		}
	});

	test('an appliance that is another one by the end of a page makes room for no other', async () => {
		const { phone, laptop } = await twoDevices();
		const own = oven(25, 'from the laptop');
		await laptop.database.householdAppliances.put(own);
		await laptop.database.outbox.add(unsentRow(alice.slot, own, own.updatedAt));
		const first = oven(30, 'from the phone');
		await pushOven(first);
		await pushOven({ ...first, appliance: 'microwave', updatedAt: minutesAgo(15) });

		for (const device of [laptop, phone]) await device.sync();

		for (const device of [phone, laptop]) {
			const held = await device.database.householdAppliances.toArray();
			expect(held.map(({ appliance, notes }) => [appliance, notes]).toSorted()).toEqual([
				['microwave', 'from the phone'],
				['oven', 'from the laptop']
			]);
		}
	});

	test('someone who signed out doesn’t change what the others on the device see', async () => {
		const shared = await openDevice(alice);
		const bobs = await openDevice(bob, shared.database);
		const own = oven(1, 'from Alice');
		await shared.database.householdAppliances.put(own);
		await shared.database.outbox.add(unsentRow(alice.slot, own, own.updatedAt));
		await finalizeProfileSignOut(shared.database, alice.profileId);
		const first = oven(5, 'from the phone');
		await pushOven(first);

		await bobs.sync();
		await expect(shared.database.householdAppliances.toArray()).resolves.toMatchObject([
			{ id: first.id, notes: 'from the phone' }
		]);

		// Hers goes up once she is back.
		await shared.database.authSlots.update(alice.slot, { sessionState: 'authenticated' });
		await shared.sync();
		await expect(
			d1.prepare('SELECT id, notes FROM household_appliances').all()
		).resolves.toMatchObject({ results: [{ id: first.id, notes: 'from Alice' }] });
	});

	test.each([
		['newer', 1, 'from the laptop'],
		['older', 9, 'from the phone']
	] as const)(
		'an appliance from before the laptop synced, when it is %s',
		async (_name, laptopMinutes, notes) => {
			const { phone, laptop } = await twoDevices();
			await laptop.database.householdAppliances.put(oven(laptopMinutes, 'from the laptop'));
			const first = oven(5, 'from the phone');
			await pushOven(first);

			await laptop.sync();
			await phone.sync();

			for (const device of [phone, laptop]) {
				await expect(device.database.householdAppliances.toArray()).resolves.toMatchObject([
					{ id: first.id, notes }
				]);
				await expect(unsent(device)).resolves.toBe(0);
			}
		}
	);

	test.each([
		['older than the edit on a later page', 20, 'edited on the phone'],
		['newer than every edit', 1, 'from the laptop']
	] as const)(
		'an appliance merges with all of a pull of more than one page, when it is %s',
		async (_name, laptopMinutes, notes) => {
			const { phone, laptop, meal } = await twoDevices();
			const first = oven(30, 'from the phone');
			await pushOven(first);
			// 110 more meals like the planned one, so the edit of the oven comes on the second page.
			await d1
				.prepare(
					`INSERT INTO sync_changes (mutation_id, actor_user_id, origin_device_id, audience_kind,
					  audience_id, entity_kind, entity_id, conflict_group, operation, resulting_revision,
					  occurred_at, payload)
					 SELECT json_extract(ids.value, '$[0]'), c.actor_user_id, c.origin_device_id,
					  c.audience_kind, c.audience_id, c.entity_kind, json_extract(ids.value, '$[1]'),
					  c.conflict_group, c.operation, c.resulting_revision, c.occurred_at,
					  json_set(c.payload, '$.payload.aggregate.id', json_extract(ids.value, '$[1]'))
					 FROM json_each(?) ids JOIN sync_changes c ON c.audience_kind = 'household'
					  AND c.entity_id = ?`
				)
				.bind(JSON.stringify(Array.from({ length: 110 }, () => [uuidv7(), uuidv7()])), meal.id)
				.run();
			await pushOven({
				...first,
				notes: 'edited on the phone',
				updatedAt: minutesAgo(10)
			});
			await laptop.database.householdAppliances.put(oven(laptopMinutes, 'from the laptop'));

			laptop.traffic.pages = 0;
			await laptop.sync();
			expect(laptop.traffic.pages).toBeGreaterThan(1);
			await phone.sync();

			for (const device of [phone, laptop]) {
				await expect(device.database.householdAppliances.toArray()).resolves.toMatchObject([
					{ id: first.id, notes }
				]);
				await expect(unsent(device)).resolves.toBe(0);
			}
			await expect(
				d1.prepare('SELECT id, notes FROM household_appliances').all()
			).resolves.toMatchObject({ results: [{ id: first.id, notes }] });
		}
	);

	test.each([
		['newer', 300, 'disallowed'],
		['older', 700, null]
	] as const)(
		'an allergy noted offline that is %s than the deletion of an earlier one',
		async (_name, laptopMinutes, preference) => {
			const { phone, laptop } = await twoDevices();
			const flour = (minutes: number) => ({
				...stamped(minutesAgo(minutes)),
				workosUserId: alice.userId,
				foodId: 'flour',
				preference: 'disallowed' as const,
				reason: 'allergy'
			});
			const push = (entry: ReturnType<typeof flour>, at: `${string}Z`, deleted: boolean) =>
				pushUserSync(new D1UserSyncRepository(d1), alice.userId, {
					protocolVersion: 1,
					deviceId: uuidv7(),
					audience: { kind: 'user', id: alice.userId },
					baseCursor: null,
					mutations: [
						{
							schemaVersion: CURRENT_SCHEMA_VERSION,
							mutationId: uuidv7(),
							originDeviceId: uuidv7(),
							entityKind: 'userFoodPreference',
							entityId: entry.id,
							conflictGroups: ['row'],
							operation: deleted ? 'delete' : 'upsert',
							occurredAt: at,
							aggregate: { ...entry, updatedAt: at, deletedAt: deleted ? at : null }
						}
					]
				});
			const first = flour(900);
			await push(first, first.updatedAt, false);
			await push(first, minutesAgo(500), true);
			// Both devices hold the deletion, or the laptop has yet to hear of either.
			await phone.sync();
			await laptop.database.userFoodPreferences.put(flour(laptopMinutes));

			await laptop.sync();
			await phone.sync();

			const live = async (device: Device) =>
				(await device.database.userFoodPreferences.toArray())
					.filter(({ deletedAt }) => deletedAt === null)
					.map((row) => row.preference);
			for (const device of [phone, laptop]) {
				await expect(live(device)).resolves.toEqual(preference === null ? [] : [preference]);
				await expect(unsent(device)).resolves.toBe(0);
			}
		}
	);
});
