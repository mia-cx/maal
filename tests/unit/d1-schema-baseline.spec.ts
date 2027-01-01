import { Miniflare } from 'miniflare';
import { afterEach, describe, expect, test } from 'vitest';

import {
	GLOBAL_FOOD_ALIAS_SEED,
	GLOBAL_FOOD_SEED,
	GLOBAL_FOOD_WEIGHT_SEED,
	GLOBAL_UNIT_ALIAS_SEED,
	GLOBAL_UNIT_SEED
} from '$lib/domain/taxonomy/global-seed.js';

import {
	D1_TEST_WORKER,
	applyD1Migration,
	applyD1Migrations,
	readD1MigrationFiles,
	schemaFingerprint
} from './d1-test-migrations.js';

const SCHEMA_FINGERPRINT = '664f84f905a204dcac25892d5c4744d24cb426bd9962b952659b8a94b748d9db';

const instances: Miniflare[] = [];

const createDatabase = async (): Promise<D1Database> => {
	const miniflare = new Miniflare(D1_TEST_WORKER);
	instances.push(miniflare);
	return miniflare.getD1Database('DB');
};

afterEach(async () => {
	await Promise.all(instances.splice(0).map((instance) => instance.dispose()));
});

describe('rewrite D1 migration baseline', () => {
	test('contains a generated baseline and deterministic taxonomy seed migration', async () => {
		const migrations = await readD1MigrationFiles();
		expect(migrations.map(({ name }) => name)).toEqual([
			'0000_rewrite_baseline.sql',
			'0001_global_taxonomy_seed.sql',
			'0002_account_deletion.sql',
			'0003_starter_foods.sql',
			'0004_household_catalog.sql',
			'0005_mcp_oauth.sql',
			'0006_membership_revision.sql',
			'0007_food_preference_name.sql',
			'0008_pictures.sql',
			'0009_catalog_ids_without_keys.sql',
			'0010_public_prices.sql',
			'0011_mcp_client_owner.sql',
			'0012_plan_switch_and_withdrawal.sql',
			'0013_referrals.sql',
			'0014_one_payment_page.sql',
			'0015_deleted_is_deleted.sql',
			'0016_food_preference_without_reason.sql'
		]);

		const database = await createDatabase();
		await applyD1Migrations(database, migrations);

		await expect(schemaFingerprint(database)).resolves.toEqual({
			objects: 156,
			tables: 56,
			indexes: 100,
			sha256: SCHEMA_FINGERPRINT
		});
	});

	test('installs the canonical global taxonomy seeds without drift', async () => {
		const database = await createDatabase();
		await applyD1Migrations(database, await readD1MigrationFiles());
		const units = await database
			.prepare('SELECT id, base_unit_id, to_base_factor, to_base_offset FROM units ORDER BY id')
			.all();
		const aliases = await database
			.prepare(
				`SELECT id, unit_id, base_unit_id, alias, plural_alias, locale, source_domain,
				        default_for_locale, created_at, updated_at
				 FROM unit_aliases ORDER BY id`
			)
			.all();

		expect(units.results).toEqual(
			[...GLOBAL_UNIT_SEED]
				.sort((left, right) => left.id.localeCompare(right.id))
				.map((unit) => ({
					id: unit.id,
					base_unit_id: unit.baseUnitId,
					to_base_factor: unit.toBaseFactor,
					to_base_offset: unit.toBaseOffset
				}))
		);
		expect(aliases.results).toEqual(
			[...GLOBAL_UNIT_ALIAS_SEED]
				.sort((left, right) => left.id.localeCompare(right.id))
				.map((alias) => ({
					id: alias.id,
					unit_id: alias.unitId,
					base_unit_id: alias.baseUnitId,
					alias: alias.alias,
					plural_alias: alias.pluralAlias,
					locale: alias.locale,
					source_domain: alias.sourceDomain,
					default_for_locale: alias.defaultForLocale ? 1 : 0,
					created_at: alias.createdAt,
					updated_at: alias.updatedAt
				}))
		);
		expect(units.results).toContainEqual({
			id: 'fahrenheit',
			base_unit_id: 'celsius',
			to_base_factor: 0.555555555555556,
			to_base_offset: -17.7777777777778
		});
		expect(aliases.results).toContainEqual(
			expect.objectContaining({
				unit_id: 'cloves',
				alias: 'teentje',
				plural_alias: 'teentjes',
				locale: 'nl-NL'
			})
		);

		const byId = (left: { id: string }, right: { id: string }) => (left.id < right.id ? -1 : 1);
		const foods = await database
			.prepare('SELECT id, default_measure_unit_id AS unitId, source, status FROM foods')
			.all<{ id: string }>();
		expect(foods.results.toSorted(byId)).toEqual(
			[...GLOBAL_FOOD_SEED]
				.map(({ id, defaultMeasureUnitId: unitId, source, status }) => ({
					id,
					unitId,
					source,
					status
				}))
				.toSorted(byId)
		);
		const names = await database
			.prepare(
				'SELECT id, food_id AS foodId, alias, plural_alias AS pluralAlias, locale FROM food_aliases'
			)
			.all<{ id: string }>();
		expect(names.results.toSorted(byId)).toEqual(
			[...GLOBAL_FOOD_ALIAS_SEED]
				.map(({ id, foodId, alias, pluralAlias, locale }) => ({
					id,
					foodId,
					alias,
					pluralAlias,
					locale
				}))
				.toSorted(byId)
		);
		const weights = await database
			.prepare('SELECT id, food_id AS foodId, unit_id AS unitId, grams, source FROM food_weights')
			.all<{ id: string }>();
		expect(weights.results.toSorted(byId)).toEqual(
			[...GLOBAL_FOOD_WEIGHT_SEED]
				.map(({ id, foodId, unitId, grams, source }) => ({ id, foodId, unitId, grams, source }))
				.toSorted(byId)
		);
	});

	test('keeps every row, column, index and check when the catalog keys go', async () => {
		const database = await createDatabase();
		const migrations = await readD1MigrationFiles();
		const at = migrations.findIndex(({ name }) => name.endsWith('_catalog_ids_without_keys.sql'));
		await applyD1Migrations(database, migrations.slice(0, at));
		const parts = ['recipe', 'meal'].flatMap((owner) => [
			`${owner}_ingredients`,
			`${owner}_instruction_events`,
			`${owner}_nutrition_facts`
		]);
		const tables = [
			'user_food_preferences',
			'user_food_display_overrides',
			'user_unit_display_overrides',
			'household_food_display_overrides',
			'household_unit_display_overrides',
			...parts
		];
		/** The columns with their types and defaults, the indexes, and the checks of every table. */
		const shape = async () =>
			Object.fromEntries(
				await Promise.all(
					tables.map(async (table) => {
						const [columns, objects] = await Promise.all([
							database
								.prepare(
									`SELECT name, type, "notnull", dflt_value, pk
								FROM pragma_table_info('${table}') WHERE name NOT IN ('food_household_id', 'reason')
								ORDER BY name`
								)
								.all(),
							database
								.prepare('SELECT type, sql FROM sqlite_schema WHERE tbl_name = ? ORDER BY name')
								.bind(table)
								.all<{ type: string; sql: string | null }>()
						]);
						const sql = objects.results.flatMap((row) => row.sql ?? []);
						const checks = sql.join('\n').match(/CONSTRAINT "?`?\w+"?`? CHECK.*/g) ?? [];
						return [
							table,
							{
								columns: columns.results,
								indexes: sql.filter((text) => /^CREATE (UNIQUE )?INDEX/.test(text)),
								checks: checks.map((text) => text.replace(/,$/, '')).toSorted()
							}
						];
					})
				)
			);
		const run = (...statements: string[]) =>
			database.batch(statements.map((statement) => database.prepare(statement)));
		await run(
			"INSERT INTO users (workos_user_id) VALUES ('alice'), ('bob')",
			"INSERT INTO households (household_id) VALUES ('home')",
			"INSERT INTO units (id, base_unit_id, source, household_id) VALUES ('mug', 'mug', 'community', 'home')",
			"INSERT INTO foods (id, source, household_id) VALUES ('crisp', 'community', 'home')",
			`INSERT INTO food_aliases (id, food_id, alias, locale, source, household_id)
			 VALUES ('crisp-name', 'crisp', 'Peanut crisp', 'en', 'community', 'home')`,
			`INSERT INTO unit_aliases (id, unit_id, base_unit_id, alias, locale, source, household_id)
			 VALUES ('mug-name', 'mug', 'mug', 'mug', 'en', 'community', 'home')`,
			`INSERT INTO user_food_preferences
			 (id, workos_user_id, food_id, food_name, preference, reason, revision, updated_at, deleted_at)
			 VALUES ('p1', 'alice', 'crisp', 'Peanut crisp', 'disallowed', 'Allergy', 7, '2026-01-02', NULL),
			  ('p2', 'bob', 'crisp', NULL, 'like', NULL, 2, '2026-01-03', '2026-01-03')`,
			...['user', 'household'].flatMap((kind) => {
				const owner = kind === 'user' ? ['workos_user_id', 'alice'] : ['household_id', 'home'];
				return [
					`INSERT INTO ${kind}_food_display_overrides
					 (id, ${owner[0]}, food_id, locale, preferred_food_alias_id, preferred_measure_unit_id,
					  preferred_measure_base_unit_id, revision)
					 VALUES ('full', '${owner[1]}', 'crisp', 'en', 'crisp-name', 'mug', 'mug', 3),
					  ('bare', '${owner[1]}', 'crisp', 'nl', NULL, NULL, NULL, 1)`,
					`INSERT INTO ${kind}_unit_display_overrides
					 (id, ${owner[0]}, base_unit_id, locale, preferred_unit_id, preferred_unit_alias_id, revision)
					 VALUES ('unit', '${owner[1]}', 'mug', 'en', 'mug', 'mug-name', 4)`
				];
			}),
			`INSERT INTO recipes (id, owner_user_id, title, image_url)
			 VALUES ('soup', 'alice', 'Soup', 'maal-picture:one'), ('stew', 'bob', 'Stew', NULL)`,
			`INSERT INTO meals (id, household_id, title, image_url)
			 VALUES ('soup', 'home', 'Soup', 'maal-picture:one')`,
			"INSERT INTO pictures (id, owner_user_id, uploaded_at) VALUES ('one', 'alice', '2026-01-01')",
			"INSERT INTO household_pictures (household_id, picture_id, owner_user_id) VALUES ('home', 'one', 'alice')",
			...['recipe', 'meal'].flatMap((owner) => [
				`INSERT INTO ${owner}_ingredients
				 (id, ${owner}_id, line_index, original_text, source_food_label, food_id, quantity,
				  quantity_max, unit_id, base_unit_id, optional, confidence)
				 VALUES ('line', 'soup', 0, '1–2 mugs crisp', 'crisp', 'crisp', 1, 2.5, 'mug', 'mug', 1, 0.5),
				  ('bare', 'soup', 1, 'salt', 'salt', NULL, NULL, NULL, NULL, NULL, 0, 0)`,
				`INSERT INTO ${owner}_instructions (id, ${owner}_id, step_index, text)
				 VALUES ('step', 'soup', 0, 'Rest for a mug.')`,
				`INSERT INTO ${owner}_instruction_events
				 (id, ${owner}_instruction_id, kind, source_text, value, unit_id, base_value, base_unit_id)
				 VALUES ('rest', 'step', 'duration', 'a mug', 1, 'mug', 1, 'mug')`,
				`INSERT INTO ${owner}_nutrition_facts
				 (id, ${owner}_id, nutrient, schema_org_property, original_text, amount, unit_id,
				  base_amount, base_unit_id)
				 VALUES ('fat', 'soup', 'fat', 'fatContent', '1 mug', 1, 'mug', 1, 'mug')`
			]),
			`INSERT INTO recipe_ingredients (id, recipe_id, line_index, original_text, source_food_label)
			 VALUES ('kept', 'stew', 0, 'beef', 'beef')`
		);
		const rows = async () =>
			Object.fromEntries(
				await Promise.all(
					tables.map(async (table) => [
						table,
						(await database.prepare(`SELECT * FROM ${table} ORDER BY id`).all()).results
					])
				)
			);
		const [before, shapeBefore] = [await rows(), await shape()];
		// The preference that has a name also gets the household it comes from. A later migration takes
		// the reasons out.
		const after = {
			...before,
			user_food_preferences: before.user_food_preferences.map((row: { id: string }) => ({
				...row,
				reason: undefined,
				food_household_id: row.id === 'p1' ? 'home' : null
			}))
		};

		await applyD1Migrations(database, migrations.slice(at));

		await expect(rows()).resolves.toEqual(after);
		await expect(shape()).resolves.toEqual(shapeBefore);
		expect(shapeBefore.recipe_ingredients.checks).toHaveLength(4);
		await run(
			'DELETE FROM foods WHERE household_id IS NOT NULL',
			"DELETE FROM units WHERE id = 'mug'"
		);
		await expect(rows()).resolves.toEqual(after);
		// They still go with their owner, and one person still has one preference for a food.
		await expect(
			run(
				"INSERT INTO user_food_preferences (id, workos_user_id, food_id, preference) VALUES ('p3', 'alice', 'crisp', 'like')"
			)
		).rejects.toThrow('UNIQUE');
		await run("DELETE FROM users WHERE workos_user_id = 'alice'", 'DELETE FROM households');
		await expect(rows()).resolves.toEqual({
			...Object.fromEntries(tables.map((table) => [table, []])),
			user_food_preferences: [expect.objectContaining({ id: 'p2' })],
			recipe_ingredients: [expect.objectContaining({ id: 'kept' })]
		});
	});

	test('takes the reasons out of food preferences and keeps everything else', async () => {
		const database = await createDatabase();
		const migrations = await readD1MigrationFiles();
		const at = migrations.findIndex(({ name }) => name.includes('_without_reason'));
		await applyD1Migrations(database, migrations.slice(0, at));
		const values = ['favourite', 'like', 'dislike', 'disallowed'];
		const logged = (preference: string, reason: object) =>
			JSON.stringify({ schemaVersion: 1, payload: { aggregate: { preference, ...reason } } });
		const log = (id: string, kind: string, payload: string) =>
			database
				.prepare(
					`INSERT INTO sync_changes (mutation_id, actor_user_id, origin_device_id, audience_kind,
					  audience_id, entity_kind, entity_id, conflict_group, operation, resulting_revision,
					  occurred_at, received_at, payload)
					 VALUES (?1, 'alice', 'phone', 'user', 'alice', ?2, ?1, 'row', 'upsert', 1, ?3, ?3, ?4)`
				)
				.bind(id, kind, '2026-01-02T00:00:00.000Z', payload);
		await database.batch([
			database.prepare("INSERT INTO users (workos_user_id) VALUES ('alice')"),
			...values.map((value) =>
				database
					.prepare(
						`INSERT INTO user_food_preferences (id, workos_user_id, food_id, preference, reason)
						 VALUES (?1, 'alice', ?1, ?1, 'Allergy')`
					)
					.bind(value)
			),
			log('preference', 'userFoodPreference', logged('disallowed', { reason: 'Allergy' })),
			log('other', 'somethingElse', logged('like', { reason: 'Its own' }))
		]);
		const rows = async () =>
			(await database.prepare('SELECT * FROM user_food_preferences ORDER BY id').all()).results;
		const before = await rows();

		await applyD1Migrations(database, migrations.slice(at));

		expect(before.map(({ preference }) => preference)).toEqual(values.toSorted());
		await expect(rows()).resolves.toEqual(before.map((row) => ({ ...row, reason: undefined })));
		await expect(
			database.prepare('SELECT payload FROM sync_changes ORDER BY seq').all()
		).resolves.toMatchObject({
			results: [
				{ payload: logged('disallowed', {}) },
				{ payload: logged('like', { reason: 'Its own' }) }
			]
		});
	});

	test('rejects a populated prototype schema without changing its data', async () => {
		const database = await createDatabase();
		await database.batch([
			database.prepare('CREATE TABLE users (workos_user_id text PRIMARY KEY NOT NULL)'),
			database.prepare(
				'CREATE TABLE households (household_id text PRIMARY KEY NOT NULL, created_by_user_id text)'
			),
			database.prepare(
				'CREATE TABLE user_recipes (id text PRIMARY KEY NOT NULL, workos_user_id text NOT NULL, title text NOT NULL)'
			),
			database.prepare(
				'CREATE TABLE household_meals (id text PRIMARY KEY NOT NULL, household_id text NOT NULL, title text NOT NULL)'
			),
			database.prepare("INSERT INTO users VALUES ('user_prototype')"),
			database.prepare("INSERT INTO households VALUES ('org_prototype', 'user_prototype')"),
			database.prepare(
				"INSERT INTO user_recipes VALUES ('recipe_prototype', 'user_prototype', 'Soup')"
			),
			database.prepare(
				"INSERT INTO household_meals VALUES ('meal_prototype', 'org_prototype', 'Soup night')"
			)
		]);

		const [baseline] = await readD1MigrationFiles();
		await expect(applyD1Migration(database, baseline!)).rejects.toThrow();
		await expect(database.prepare('SELECT workos_user_id FROM users').all()).resolves.toMatchObject(
			{ results: [{ workos_user_id: 'user_prototype' }] }
		);
		await expect(database.prepare('SELECT id FROM user_recipes').all()).resolves.toMatchObject({
			results: [{ id: 'recipe_prototype' }]
		});
		await expect(
			database.prepare("SELECT name FROM sqlite_schema WHERE name = 'household_appliances'").first()
		).resolves.toBeNull();
	});
});
