import 'fake-indexeddb/auto';

import { uuidv7 } from 'uuidv7';
import { describe, expect, test } from 'vitest';

import { planRecipeAsMeal, saveMealCheckIn, updateMealHeader } from '$lib/client/meals/index.js';
import { CURRENT_SCHEMA_VERSION } from '$lib/domain/contracts/versions.js';
import { copyRecipeIntoMeal, planRecipeFollowingMeal } from '$lib/domain/meals/recipe-following.js';
import type { RecipeAggregate } from '$lib/domain/recipes/schema.js';
import { discoverActiveHouseholds } from '$lib/server/auth-slots/discovery.js';
import { D1RemoteDomainPort } from '$lib/server/domain/remote-port.js';
import { readStoredMemberships } from '$lib/server/household-administration/memberships.js';
import { HouseholdAdministrationRepository } from '$lib/server/household-administration/repository.js';
import {
	D1HouseholdSyncRepository,
	backfillHouseholdSync,
	bootstrapHouseholdSync
} from '$lib/server/sync/index.js';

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
	permissions,
	pushCheckIn,
	pushMeal,
	pushVersions,
	rerunMigration,
	saveRecipe,
	storedVersionIds,
	titles
} from './meal-recipe-test-helpers.js';

describe('a member leaving the household', () => {
	const revoke = (userId: string, database: D1Database = d1) =>
		new HouseholdAdministrationRepository(database).markMembershipRevoked(
			`membership_${userId}`,
			new Date().toISOString()
		);

	const followers = async (recipeId: string) =>
		(
			await d1
				.prepare('SELECT id FROM meals WHERE followed_recipe_id = ?')
				.bind(recipeId)
				.all<{ id: string }>()
		).results.map(({ id }) => id);

	test('copies the meals of their recipes as they showed, and their later edits stay private', async () => {
		const aliceDevice = await openDevice(alice);
		const bobDevice = await openDevice(bob);
		const recipe = await saveRecipe(aliceDevice);
		const meal = await planRecipeAsMeal(aliceDevice.database, aliceDevice.context, recipe.id, {
			date: '2099-01-01'
		});
		await aliceDevice.sync();
		await bobDevice.sync();

		await revoke(alice.userId);
		await editRecipe(aliceDevice, recipe.id, 'Private after leaving');
		await aliceDevice.syncUser();
		await bobDevice.sync();

		await expect(followers(recipe.id)).resolves.toEqual([]);
		await expect(bobDevice.database.meals.get(meal.id)).resolves.toMatchObject({
			title: 'Sunday soup',
			sourceRecipeId: recipe.id
		});
		expect(await titles(bobDevice.database)).toEqual(new Map([[meal.id, 'Sunday soup']]));
		const port = new D1RemoteDomainPort(d1, MCP_TEST_DEVICE);
		await expect(port.getHouseholdMeal(householdId, meal.id)).resolves.toMatchObject({
			title: 'Sunday soup',
			followsRecipe: false
		});
	});

	test.each([
		[
			'a new meal of their recipe commits between the revocation’s reads and its write',
			'meal-first'
		],
		['the revocation commits between a new meal’s reads and its write', 'revocation-first']
	] as const)('converges when %s', async (_name, order) => {
		const aliceDevice = await openDevice(alice);
		const recipe = await saveRecipe(aliceDevice);
		await planRecipeAsMeal(aliceDevice.database, aliceDevice.context, recipe.id, {
			date: '2099-01-01'
		});
		await aliceDevice.sync();
		const late = planRecipeFollowingMeal({
			recipe,
			householdId,
			mealId: uuidv7(),
			occurredAt: new Date().toISOString()
		});
		const pushLate = (database?: D1Database) => pushMeal(alice.userId, late, undefined, database);

		if (order === 'meal-first') {
			await revoke(
				alice.userId,
				beforeNextBatch(() => pushLate())
			);
			await expect(
				d1.prepare('SELECT title FROM meals WHERE id = ?').bind(late.id).first()
			).resolves.toEqual({ title: 'Sunday soup' });
		} else {
			await expect(pushLate(beforeNextBatch(() => revoke(alice.userId)))).resolves.toMatchObject({
				status: 'rejected',
				errorCode: 'recipe_not_shared'
			});
		}

		await expect(followers(recipe.id)).resolves.toEqual([]);
	});

	/**
	 * D1 whose next recipe-version read waits until Alice leaves and then edits her recipe in
	 * private, as when both land between a reader's meal read and its version read.
	 */
	const leavesBeforeVersionRead = (recipe: RecipeAggregate): D1Database => {
		let pending = true;
		const leaveThenEdit = async () => {
			await revoke(alice.userId);
			await new D1RemoteDomainPort(d1, MCP_TEST_DEVICE).writeUserRecipe({
				actorUserId: alice.userId,
				aggregate: { ...recipe, title: 'Private after leaving' },
				conflictGroups: ['header'],
				operation: 'upsert'
			});
		};
		return new Proxy(d1, {
			get(target, key) {
				if (key === 'prepare') {
					return (sql: string) => {
						const statement = target.prepare(sql);
						if (!pending || !sql.includes('FROM recipe_versions')) return statement;
						return {
							bind: (...values: unknown[]) => {
								const bound = statement.bind(...values);
								return {
									all: async () => {
										if (pending) {
											pending = false;
											await leaveThenEdit();
										}
										return bound.all();
									}
								};
							}
						};
					};
				}
				const value = Reflect.get(target, key);
				return typeof value === 'function' ? value.bind(target) : value;
			}
		});
	};

	test('a household bootstrap racing the departure never shares the leaver’s later edits', async () => {
		const aliceDevice = await openDevice(alice);
		const recipe = await saveRecipe(aliceDevice);
		const meal = await planRecipeAsMeal(aliceDevice.database, aliceDevice.context, recipe.id, {
			date: '2099-01-01'
		});
		await aliceDevice.sync();

		const page = await bootstrapHouseholdSync(
			new D1HouseholdSyncRepository(leavesBeforeVersionRead(recipe)),
			householdId,
			{
				protocolVersion: 1,
				deviceId: uuidv7(),
				audience: { kind: 'household', id: householdId },
				manifest: [],
				afterEntityKey: null,
				limit: 100
			}
		);

		expect(page.aggregates.map(({ entityId }) => entityId)).toContain(meal.id);
		expect(JSON.stringify(page.aggregates)).not.toContain('Private after leaving');
	});

	test('an MCP meal read racing the departure shows the copy, not the leaver’s later edit', async () => {
		const aliceDevice = await openDevice(alice);
		const recipe = await saveRecipe(aliceDevice);
		const meal = await planRecipeAsMeal(aliceDevice.database, aliceDevice.context, recipe.id, {
			date: '2099-01-01'
		});
		await aliceDevice.sync();

		const port = new D1RemoteDomainPort(leavesBeforeVersionRead(recipe), MCP_TEST_DEVICE);
		await expect(port.getHouseholdMeal(householdId, meal.id)).resolves.toMatchObject({
			title: 'Sunday soup',
			followsRecipe: false
		});
	});

	/** Alice’s recipe, planned and in D1, with one version. */
	const planned = async () => {
		const device = await openDevice(alice);
		const recipe = await saveRecipe(device);
		const meal = await planRecipeAsMeal(device.database, device.context, recipe.id, {
			date: '2099-01-01'
		});
		await device.sync();
		return { device, recipe, meal };
	};
	const storedMeal = (mealId: string) =>
		d1
			.prepare('SELECT title, followed_recipe_id AS follows FROM meals WHERE id = ?')
			.bind(mealId)
			.first();

	test('a check-in waits for the version it was cooked with, and the copy then shows that one', async () => {
		const { device, recipe, meal } = await planned();
		await editRecipe(device, recipe.id, 'Offline edit');
		await saveMealCheckIn(device.database, device.context, meal.id, {
			status: 'cooked',
			verdict: 'repeat'
		});
		const later = await planRecipeAsMeal(device.database, device.context, recipe.id);
		const checkIns = () =>
			d1.prepare('SELECT COUNT(*) AS count FROM meal_check_ins').first('count');

		// The household syncs before the person does. Only the check-in stays behind.
		await device.syncHousehold();
		await expect(checkIns()).resolves.toBe(0);
		await expect(storedMeal(later.id)).resolves.toEqual({ title: null, follows: recipe.id });
		await device.database.outbox
			.filter(({ status }) => status === 'pending')
			.modify({ nextAttemptAt: joinedAt });
		await device.sync();
		await expect(checkIns()).resolves.toBe(1);
		await editRecipe(device, recipe.id, 'After cooking');
		await device.syncUser();
		await revoke(alice.userId);

		await expect(storedMeal(meal.id)).resolves.toEqual({ title: 'Offline edit', follows: null });
	});

	test('a check-in names no version of another recipe, nor one its meal can’t have', async () => {
		const { device, meal } = await planned();
		const other = await saveRecipe(device);
		await device.syncUser();
		const [version] = await storedVersionIds(other.id);
		const pins = async (mealId: string | null, id: string = uuidv7()) => {
			const { checkIn } = await saveMealCheckIn(device.database, device.context, meal.id, {
				status: 'cooked',
				verdict: 'repeat'
			});
			await expect(
				pushCheckIn(alice.userId, { ...checkIn, id, mealId, recipeVersionId: version })
			).resolves.toMatchObject({ status: 'accepted' });
			return d1
				.prepare('SELECT recipe_version_id FROM meal_check_ins WHERE id = ?')
				.bind(id)
				.first('recipe_version_id');
		};

		await expect(pins(meal.id)).resolves.toBeNull();
		await expect(pins(null)).resolves.toBeNull();
	});

	const membershipOf = (userId: string) =>
		d1
			.prepare(
				'SELECT membership_id AS id, status FROM household_memberships WHERE workos_user_id = ?'
			)
			.bind(userId)
			.first();

	/** Leaves no recipe in D1, nor a change that still holds one. */
	const loseRecipes = () =>
		d1.batch([
			d1.prepare('DELETE FROM recipes'),
			d1.prepare("DELETE FROM sync_changes WHERE entity_kind = 'recipe'")
		]);

	test.each([
		['the version its check-in names is not in D1', 'pin', 'Sunday soup'],
		['its recipe came before any version with content', 'content', 'Sunday soup'],
		['nothing of its recipe is left', 'everything', 'Meal']
	] as const)('ends the link of a meal when %s', async (_name, missing, title) => {
		const { device, recipe, meal } = await planned();
		await saveMealCheckIn(device.database, device.context, meal.id, {
			status: 'cooked',
			verdict: 'repeat'
		});
		await device.sync();
		if (missing === 'pin') {
			await d1.prepare('UPDATE meal_check_ins SET recipe_version_id = ?').bind(uuidv7()).run();
		} else {
			await d1.prepare('UPDATE recipe_versions SET recipe = NULL').run();
		}
		if (missing === 'everything') await loseRecipes();

		await revoke(alice.userId);

		await expect(followers(recipe.id)).resolves.toEqual([]);
		await expect(storedMeal(meal.id)).resolves.toEqual({ title, follows: null });
		await expect(membershipOf(alice.userId)).resolves.toMatchObject({ status: 'revoked' });
	});

	const administration = (database: D1Database = d1) =>
		new HouseholdAdministrationRepository(database);
	const identityOf = (userId: string, id = `membership_${userId}`) => ({
		id,
		householdId,
		workosUserId: userId,
		roleSlug: 'member' as const,
		permissions: [...permissions],
		directoryManaged: false,
		createdAt: joinedAt,
		updatedAt: joinedAt
	});
	const storedNow = () => readStoredMemberships(d1, { householdId });
	/** Alice joins again, which gives her a new membership, and plans her recipe. */
	const rejoinAndPlan = async (recipe: RecipeAggregate) => {
		await administration().projectMembership(
			identityOf(alice.userId, 'membership_again'),
			await storedNow(),
			new Date().toISOString()
		);
		const meal = planRecipeFollowingMeal({
			recipe,
			householdId,
			mealId: uuidv7(),
			occurredAt: new Date().toISOString(),
			options: { date: '2099-01-01' }
		});
		await expect(pushMeal(alice.userId, meal)).resolves.toMatchObject({ status: 'accepted' });
		return meal;
	};

	test('a refresh from before someone rejoined leaves their new membership and meals alone', async () => {
		const { recipe } = await planned();
		let meal: { readonly id: string } | undefined;

		await administration(
			beforeNextBatch(async () => {
				meal = await rejoinAndPlan(recipe);
			})
		).projectMemberships([identityOf(bob.userId)], await storedNow(), new Date().toISOString());

		await expect(membershipOf(alice.userId)).resolves.toEqual({
			id: 'membership_again',
			status: 'active'
		});
		await expect(followers(recipe.id)).resolves.toContain(meal!.id);
	});

	test('a refresh from before someone left doesn’t bring them back', async () => {
		await planned();
		const asked = await storedNow();
		await revoke(alice.userId);
		const refresh = (before: typeof asked) =>
			administration().projectMemberships(
				[identityOf(alice.userId), identityOf(bob.userId)],
				before,
				'2999-01-01T00:00:00.000Z'
			);

		await refresh(asked);
		await expect(membershipOf(alice.userId)).resolves.toMatchObject({ status: 'revoked' });

		// One that asked after she left knows better.
		await refresh(await storedNow());
		await expect(membershipOf(alice.userId)).resolves.toMatchObject({ status: 'active' });
	});

	test.each([
		[
			'an answer about one member',
			async () =>
				administration().projectMembership(
					identityOf(alice.userId, 'membership_again'),
					await storedNow(),
					new Date().toISOString()
				)
		],
		[
			'a refresh',
			async () =>
				administration().projectMemberships(
					[identityOf(alice.userId, 'membership_again'), identityOf(bob.userId)],
					await storedNow(),
					new Date().toISOString()
				)
		],
		[
			'a sign-in',
			async () =>
				discoverActiveHouseholds({
					database: d1,
					workosUserId: alice.userId,
					asked: await storedNow(),
					liveMemberships: [
						{
							membershipId: 'membership_again',
							householdId,
							householdName: 'Family',
							roleSlug: 'member',
							permissions: [...permissions]
						}
					],
					now: new Date().toISOString()
				})
		]
	] as const)(
		'someone %s shows under a new membership left first, and then joined',
		async (_name, answer) => {
			const { device, recipe, meal } = await planned();

			await answer();

			await expect(membershipOf(alice.userId)).resolves.toEqual({
				id: 'membership_again',
				status: 'active'
			});
			await expect(storedMeal(meal.id)).resolves.toEqual({ title: 'Sunday soup', follows: null });
			await editRecipe(device, recipe.id, 'Not planned here any more');
			await device.syncUser();
			const { results } = await d1
				.prepare("SELECT payload FROM sync_changes WHERE audience_kind = 'household'")
				.all();
			expect(JSON.stringify(results)).not.toContain('Not planned here any more');
		}
	);

	test('a departure whose answer got lost leaves a rejoined member alone', async () => {
		const { recipe } = await planned();
		let meal: { readonly id: string } | undefined;

		await revoke(
			alice.userId,
			afterNextBatch(async () => {
				meal = await rejoinAndPlan(recipe);
				throw new Error('The answer got lost.');
			})
		);

		await expect(membershipOf(alice.userId)).resolves.toEqual({
			id: 'membership_again',
			status: 'active'
		});
		await expect(followers(recipe.id)).resolves.toEqual([meal!.id]);
	});

	test('a departure writes nothing for a household that is gone', async () => {
		const { recipe } = await planned();
		await d1.prepare('UPDATE recipe_versions SET recipe = NULL').run();
		await loseRecipes();
		expect(await followers(recipe.id)).toHaveLength(1);
		const purge = () =>
			d1.batch(
				[
					'DELETE FROM households',
					...['changes', 'entity_versions', 'scope_state', 'tombstones'].map(
						(table) => `DELETE FROM sync_${table} WHERE audience_kind = 'household'`
					)
				].map((sql) => d1.prepare(sql))
			);

		await revoke(alice.userId, beforeNextBatch(purge));

		await expect(
			d1
				.prepare(
					`SELECT (SELECT COUNT(*) FROM sync_changes WHERE audience_kind = 'household')
					 + (SELECT COUNT(*) FROM sync_tombstones WHERE audience_kind = 'household')
					 + (SELECT COUNT(*) FROM sync_scope_state WHERE audience_kind = 'household') AS rows`
				)
				.first('rows')
		).resolves.toBe(0);
	});

	test('a new membership waits when the old one was seen again in between', async () => {
		const { meal } = await planned();
		const asked = await storedNow();
		const answer = async (id: string, before: typeof asked) =>
			administration().projectMembership(
				identityOf(alice.userId, id),
				before,
				new Date().toISOString()
			);
		// Another refresh with the old membership lands first, and raises the revision by one.
		await answer(`membership_${alice.userId}`, asked);

		await answer('membership_again', asked);
		await expect(membershipOf(alice.userId)).resolves.toEqual({
			id: `membership_${alice.userId}`,
			status: 'active'
		});

		await answer('membership_again', await storedNow());
		await expect(membershipOf(alice.userId)).resolves.toEqual({
			id: 'membership_again',
			status: 'active'
		});
		await expect(storedMeal(meal.id)).resolves.toEqual({ title: 'Sunday soup', follows: null });
	});

	/** Everything D1 holds of the household, to see that nothing changed. */
	const everything = async () =>
		Promise.all(
			['household_memberships', 'meals', 'sync_changes', 'sync_entity_versions'].map(
				async (table) => (await d1.prepare(`SELECT * FROM ${table}`).all()).results
			)
		);

	test('ending a membership that already ended does nothing at all', async () => {
		await planned();
		await revoke(alice.userId);
		const before = await everything();

		await revoke(alice.userId);

		await expect(everything()).resolves.toEqual(before);
	});

	test.each([
		['a plain title', null],
		['the last title it had itself', 'Our own name']
	] as const)(
		'the migration ends the links that departures once left, with %s',
		async (_name, title) => {
			const bobDevice = await openDevice(bob);
			const { device, recipe, meal } = await planned();
			await bobDevice.sync();
			expect(await titles(bobDevice.database)).toEqual(new Map([[meal.id, 'Sunday soup']]));
			if (title !== null) {
				await d1
					.prepare(
						`UPDATE sync_changes SET payload = json_set(payload, '$.payload.aggregate.title', ?)
						 WHERE audience_kind = 'household' AND entity_id = ?`
					)
					.bind(title, meal.id)
					.run();
			}
			await d1
				.prepare("UPDATE household_memberships SET status = 'revoked' WHERE workos_user_id = ?")
				.bind(alice.userId)
				.run();
			await editRecipe(device, recipe.id, 'Private after leaving');
			await device.syncUser();

			await rerunMigration('0006_membership_revision.sql');

			await expect(
				d1
					.prepare(
						`SELECT title, date, source_recipe_id AS source, followed_recipe_id AS follows
						 FROM meals WHERE id = ?`
					)
					.bind(meal.id)
					.first()
			).resolves.toEqual({
				title: title ?? 'Meal',
				date: '2099-01-01',
				source: null,
				follows: null
			});
			// A device that has the meal gets it, and one that starts fresh.
			for (const held of [bobDevice, await openDevice(bob)]) {
				await held.sync();
				expect(await titles(held.database)).toEqual(new Map([[meal.id, title ?? 'Meal']]));
			}
			await updateMealHeader(bobDevice.database, bobDevice.context, meal.id, {
				title: 'Pasta',
				description: null,
				cookTimeMinutes: null
			});
			await bobDevice.sync();
			await expect(storedMeal(meal.id)).resolves.toEqual({ title: 'Pasta', follows: null });
		}
	);

	test('the migration leaves the links of members alone', async () => {
		await planned();
		const before = await everything();
		await rerunMigration('0006_membership_revision.sql');
		await expect(everything()).resolves.toEqual(before);
	});

	test('a record with one ID for two lines is refused, and a copy of a stored one keeps both', async () => {
		const { device, recipe, meal } = await planned();
		const [version] = await device.database.recipeVersions.toArray();
		const [line] = recipe.ingredients;
		const twice = {
			...recipe,
			ingredients: [line!, { ...line!, lineIndex: 1, originalText: 'and more tomatoes' }]
		};
		await expect(
			pushVersions(alice.userId, [{ ...version, id: uuidv7(), recipe: twice }])
		).resolves.toMatchObject([{ status: 'rejected', errorCode: 'part_id_repeated' }]);
		await expect(
			pushMeal(alice.userId, {
				...copyRecipeIntoMeal(
					planRecipeFollowingMeal({
						recipe,
						householdId,
						mealId: uuidv7(),
						occurredAt: joinedAt
					}),
					twice
				)
			})
		).resolves.toMatchObject({ status: 'rejected', errorCode: 'part_id_repeated' });

		await d1.prepare('UPDATE recipe_versions SET recipe = ?').bind(JSON.stringify(twice)).run();
		await revoke(alice.userId);

		const { results } = await d1
			.prepare('SELECT id, original_text AS text FROM meal_ingredients ORDER BY line_index')
			.all<{ id: string; text: string }>();
		expect(results.map(({ text }) => text)).toEqual([line!.originalText, 'and more tomatoes']);
		const change = await d1
			.prepare(
				`SELECT payload FROM sync_changes WHERE audience_kind = 'household' AND entity_id = ?
				 ORDER BY seq DESC LIMIT 1`
			)
			.bind(meal.id)
			.first<string>('payload');
		expect(
			(
				JSON.parse(change!) as {
					payload: { aggregate: { ingredients: { id: string }[] } };
				}
			).payload.aggregate.ingredients.map(({ id }) => id)
		).toEqual(results.map(({ id }) => id));
	});

	test('a check-in loses its version when its meal gets another recipe, before or as it lands', async () => {
		const { device, recipe, meal } = await planned();
		const other = await saveRecipe(device);
		const elsewhere = await planRecipeAsMeal(device.database, device.context, other.id);
		await device.sync();
		const { checkIn } = await saveMealCheckIn(device.database, device.context, meal.id, {
			status: 'cooked',
			verdict: 'repeat'
		});
		const pin = () =>
			d1
				.prepare('SELECT recipe_version_id FROM meal_check_ins WHERE id = ?')
				.bind(checkIn.id)
				.first('recipe_version_id');
		await expect(pushCheckIn(alice.userId, checkIn)).resolves.toMatchObject({ status: 'accepted' });
		await expect(pin()).resolves.toBe(checkIn.recipeVersionId);

		// Its version stays with it when the meal goes, but doesn't move along to another meal.
		await pushCheckIn(alice.userId, { ...checkIn, mealId: null });
		await expect(pin()).resolves.toBe(checkIn.recipeVersionId);
		const copy = copyRecipeIntoMeal(
			planRecipeFollowingMeal({
				recipe: other,
				householdId,
				mealId: elsewhere.id,
				occurredAt: new Date().toISOString()
			}),
			other
		);
		await pushMeal(alice.userId, copy);
		await pushCheckIn(alice.userId, { ...checkIn, mealId: elsewhere.id });
		await expect(pin()).resolves.toBeNull();

		const replaceMeal = async () => {
			await new D1RemoteDomainPort(d1, MCP_TEST_DEVICE).writeHouseholdMeal({
				actorUserId: alice.userId,
				householdId,
				aggregate: {
					...(await device.database.meals.get(meal.id)),
					deletedAt: new Date().toISOString()
				} as never,
				conflictGroups: ['deletion'],
				operation: 'delete'
			});
			await expect(
				pushMeal(
					alice.userId,
					planRecipeFollowingMeal({
						recipe: other,
						householdId,
						mealId: meal.id,
						occurredAt: new Date().toISOString()
					})
				)
			).resolves.toMatchObject({ status: 'accepted' });
		};
		expect(recipe.id).not.toBe(other.id);
		await pushCheckIn(alice.userId, checkIn, beforeNextBatch(replaceMeal));
		await expect(pin()).resolves.toBeNull();
	});

	test('in a backfill, only the check-in without its version waits', async () => {
		const { device, meal } = await planned();
		const other = await planRecipeAsMeal(device.database, device.context, meal.sourceRecipeId!);
		await device.sync();
		const checkIns = await Promise.all(
			[meal.id, other.id].map(
				async (id) =>
					(
						await saveMealCheckIn(device.database, device.context, id, {
							status: 'cooked',
							verdict: 'repeat'
						})
					).checkIn
			)
		);
		const [waiting, ready] = [{ ...checkIns[0]!, recipeVersionId: uuidv7() }, checkIns[1]!];

		const { receipts } = await backfillHouseholdSync(
			new D1HouseholdSyncRepository(d1),
			householdId,
			alice.userId,
			{
				protocolVersion: 1,
				deviceId: uuidv7(),
				audience: { kind: 'household', id: householdId },
				checkpoint: {
					entityKind: 'meal_check_in',
					lastAggregateId: null,
					processedCount: 0,
					priorityBoundary: null
				},
				mutations: [waiting, ready].map((checkIn) => ({
					schemaVersion: CURRENT_SCHEMA_VERSION,
					mutationId: uuidv7(),
					originDeviceId: uuidv7(),
					entityKind: 'meal_check_in' as const,
					entityId: checkIn.id,
					conflictGroups: ['response'] as [string],
					operation: 'upsert' as const,
					occurredAt: checkIn.updatedAt,
					aggregate: checkIn
				}))
			}
		);

		expect(receipts.map(({ status }) => status)).toEqual(['accepted']);
		await expect(d1.prepare('SELECT id FROM meal_check_ins').first('id')).resolves.toBe(ready.id);
	});

	test('a link that a departure left behind shares nothing', async () => {
		const { device, recipe } = await planned();
		await d1
			.prepare("UPDATE household_memberships SET status = 'revoked' WHERE workos_user_id = ?")
			.bind(alice.userId)
			.run();
		await editRecipe(device, recipe.id, 'Private after leaving');
		await device.syncUser();

		const { aggregates } = await bootstrapHouseholdSync(
			new D1HouseholdSyncRepository(d1),
			householdId,
			{
				protocolVersion: 1,
				deviceId: uuidv7(),
				audience: { kind: 'household', id: householdId },
				manifest: [],
				afterEntityKey: null,
				limit: 100
			}
		);
		expect(aggregates.map(({ entityKind }) => entityKind)).toEqual(['meal']);
	});

	test('the copy shows what the next check-in was cooked with when the first names no version', async () => {
		const { device, recipe, meal } = await planned();
		const bobDevice = await openDevice(bob);
		await bobDevice.sync();
		await saveMealCheckIn(device.database, device.context, meal.id, {
			status: 'cooked',
			verdict: 'repeat'
		});
		await device.sync();
		await d1.prepare('UPDATE meal_check_ins SET recipe_version_id = ?').bind(uuidv7()).run();
		await editRecipe(device, recipe.id, 'With cream');
		await device.syncUser();
		const { checkIn } = await saveMealCheckIn(bobDevice.database, bobDevice.context, meal.id, {
			status: 'cooked',
			verdict: 'repeat'
		});

		// Bob’s arrives after the departure was planned, right before it is written.
		await revoke(
			alice.userId,
			beforeNextBatch(() => pushCheckIn(bob.userId, checkIn))
		);
		await bobDevice.sync();

		await expect(bobDevice.database.meals.get(meal.id)).resolves.toMatchObject({
			title: 'Sunday soup',
			sourceRecipeId: recipe.id
		});
	});

	/** An edit of the recipe that only Alice’s device has, and a way to delete the meal. */
	const editAndUnplan = async (
		{ device, recipe, meal }: Awaited<ReturnType<typeof planned>>,
		title: string
	) => {
		await editRecipe(device, recipe.id, title);
		const edit = (await device.database.recipeVersions.toArray()).find(
			(version) => (version.recipe as { title: string }).title === title
		)!;
		const stored = await device.database.meals.get(meal.id);
		const unplan = () =>
			new D1RemoteDomainPort(d1, MCP_TEST_DEVICE).writeHouseholdMeal({
				actorUserId: bob.userId,
				householdId,
				aggregate: { ...stored, deletedAt: new Date().toISOString() } as never,
				conflictGroups: ['deletion'],
				operation: 'delete'
			});
		return { edit, unplan };
	};

	test('a new meal brings an edit that landed after the last other meal went', async () => {
		const start = await planned();
		const bobDevice = await openDevice(bob);
		await bobDevice.sync();
		const { edit, unplan } = await editAndUnplan(start, 'Edited in between');
		const next = planRecipeFollowingMeal({
			recipe: start.recipe,
			householdId,
			mealId: uuidv7(),
			occurredAt: new Date().toISOString(),
			options: { date: '2099-01-01' }
		});

		const between = beforeNextBatch(async () => {
			await unplan();
			await pushVersions(alice.userId, [edit]);
		});
		await expect(pushMeal(alice.userId, next, undefined, between)).resolves.toMatchObject({
			status: 'accepted'
		});
		await bobDevice.sync();

		expect(await titles(bobDevice.database)).toEqual(new Map([[next.id, 'Edited in between']]));
	});

	test('an edit racing the last meal of its recipe stays private', async () => {
		const { edit, unplan } = await editAndUnplan(await planned(), 'Private again');

		await expect(
			pushVersions(alice.userId, [edit], beforeNextBatch(unplan))
		).resolves.toMatchObject([{ status: 'accepted' }]);

		const { results } = await d1
			.prepare("SELECT payload FROM sync_changes WHERE audience_kind = 'household'")
			.all<{ payload: string }>();
		expect(JSON.stringify(results)).not.toContain('Private again');
	});
});
