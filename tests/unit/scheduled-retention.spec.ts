import { Miniflare } from 'miniflare';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import {
	pruneSyncRetentionBatch,
	readD1ServerNow,
	runScheduledSyncRetention
} from '$lib/server/maintenance/index.js';
import {
	D1HouseholdSyncRepository,
	D1UserSyncRepository,
	pullHouseholdSync,
	pullUserSync
} from '$lib/server/sync/index.js';
import { D1_TEST_WORKER, applyD1Migrations, readD1MigrationFiles } from './d1-test-migrations.js';

let miniflare: Miniflare;
let database: D1Database;

beforeEach(async () => {
	miniflare = new Miniflare(D1_TEST_WORKER);
	database = await miniflare.getD1Database('DB');
	await applyD1Migrations(database, await readD1MigrationFiles());
});

afterEach(async () => {
	await miniflare.dispose();
});

const insertChange = async (input: {
	audienceKind: 'user' | 'household';
	audienceId: string;
	mutationId: string;
	receivedAt?: string;
	tombstoneExpiresAt?: string | null;
}): Promise<number> => {
	await database
		.prepare(
			`INSERT INTO sync_changes
			 (mutation_id, actor_user_id, origin_device_id, audience_kind, audience_id, entity_kind,
			  entity_id, conflict_group, operation, resulting_revision, occurred_at, received_at,
			  payload, tombstone_expires_at)
			 VALUES (?, 'user_actor', 'device_test', ?, ?, 'recipe', ?, 'header', 'upsert', 1,
			  '2000-01-01T00:00:00.000Z', ?, ?, ?)`
		)
		.bind(
			input.mutationId,
			input.audienceKind,
			input.audienceId,
			`recipe_${input.mutationId}`,
			input.receivedAt ?? '2000-01-01T00:00:00.000Z',
			JSON.stringify({
				schemaVersion: 1,
				payload: { conflictGroups: ['header'], aggregate: {} }
			}),
			input.tombstoneExpiresAt ?? null
		)
		.run();
	const row = await database
		.prepare('SELECT seq FROM sync_changes WHERE mutation_id = ?')
		.bind(input.mutationId)
		.first<{ seq: number }>();
	return row!.seq;
};

const insertScope = async (
	audienceKind: 'user' | 'household',
	audienceId: string,
	latestSequence: number
): Promise<void> => {
	await database
		.prepare(
			`INSERT INTO sync_scope_state
			 (audience_kind, audience_id, bootstrap_generation, earliest_retained_sequence, latest_sequence)
			 VALUES (?, ?, 1, 0, ?)`
		)
		.bind(audienceKind, audienceId, latestSequence)
		.run();
};

const insertExpiringMetadata = async (
	audienceKind: 'user' | 'household',
	audienceId: string,
	sequence: number,
	suffix: string
): Promise<void> => {
	await database.batch([
		database
			.prepare(
				`INSERT INTO sync_mutation_receipts
				 (mutation_id, audience_kind, audience_id, entity_kind, entity_id, status, sequence,
				  resulting_revision, error_code, created_at, retain_until)
				 VALUES (?, ?, ?, 'recipe', ?, 'accepted', ?, 1, NULL,
				  '2000-01-01T00:00:00.000Z', '2001-01-01T00:00:00.000Z')`
			)
			.bind(`receipt_${suffix}`, audienceKind, audienceId, `recipe_${suffix}`, sequence),
		database
			.prepare(
				`INSERT INTO sync_tombstones
				 (audience_kind, audience_id, entity_kind, entity_id, deletion_sequence, deleted_at,
				  expires_at, previous_server_ack)
				 VALUES (?, ?, 'recipe', ?, ?, '2000-01-01T00:00:00.000Z',
				  '2001-01-01T00:00:00.000Z', 1)`
			)
			.bind(audienceKind, audienceId, `recipe_${suffix}`, sequence)
	]);
};

describe('scheduled D1 sync retention', () => {
	test('bounds deletion, advances only affected floors, and forces stale cursors to bootstrap', async () => {
		const firstSequence = await insertChange({
			audienceKind: 'user',
			audienceId: 'user_alice',
			mutationId: 'mutation_alice_1'
		});
		const secondSequence = await insertChange({
			audienceKind: 'user',
			audienceId: 'user_alice',
			mutationId: 'mutation_alice_2'
		});
		const bobSequence = await insertChange({
			audienceKind: 'user',
			audienceId: 'user_bob',
			mutationId: 'mutation_bob'
		});
		const householdSequence = await insertChange({
			audienceKind: 'household',
			audienceId: 'org_family',
			mutationId: 'mutation_household'
		});
		await insertScope('user', 'user_alice', secondSequence);
		await insertScope('user', 'user_bob', bobSequence);
		await insertScope('household', 'org_family', householdSequence);

		const result = await pruneSyncRetentionBatch(database, {
			audienceKind: 'user',
			now: '2026-08-22T00:00:00.000Z',
			changeCutoff: '2026-05-24T00:00:00.000Z',
			batchSize: 1
		});

		expect(result).toMatchObject({ changesDeleted: 1, scopesAdvanced: 1 });
		await expect(
			database.prepare('SELECT seq FROM sync_changes WHERE seq = ?').bind(firstSequence).first()
		).resolves.toBeNull();
		await expect(
			database
				.prepare("SELECT COUNT(*) AS count FROM sync_changes WHERE audience_kind = 'household'")
				.first<{ count: number }>()
		).resolves.toEqual({ count: 1 });
		await expect(
			database
				.prepare(
					`SELECT earliest_retained_sequence, bootstrap_generation FROM sync_scope_state
					 WHERE audience_kind = 'user' AND audience_id = 'user_alice'`
				)
				.first()
		).resolves.toEqual({
			earliest_retained_sequence: secondSequence,
			bootstrap_generation: 2
		});
		await expect(
			database
				.prepare(
					`SELECT earliest_retained_sequence, bootstrap_generation FROM sync_scope_state
					 WHERE audience_kind = 'user' AND audience_id = 'user_bob'`
				)
				.first()
		).resolves.toEqual({ earliest_retained_sequence: 0, bootstrap_generation: 1 });
		await expect(
			pullUserSync(new D1UserSyncRepository(database), 'user_alice', {
				protocolVersion: 1,
				deviceId: '01990c69-7f00-7000-8000-000000000001',
				audience: { kind: 'user', id: 'user_alice' },
				after: 0,
				limit: 10
			})
		).rejects.toMatchObject({ _tag: 'SyncBootstrapRequired', retainedFloor: secondSequence });
	});

	test('uses D1 time and prunes both audience kinds without crossing their row scopes', async () => {
		const userSequence = await insertChange({
			audienceKind: 'user',
			audienceId: 'user_alice',
			mutationId: 'mutation_user'
		});
		const householdSequence = await insertChange({
			audienceKind: 'household',
			audienceId: 'org_family',
			mutationId: 'mutation_household'
		});
		await insertScope('user', 'user_alice', userSequence);
		await insertScope('household', 'org_family', householdSequence);
		await insertExpiringMetadata('user', 'user_alice', userSequence, 'user');
		await insertExpiringMetadata('household', 'org_family', householdSequence, 'household');

		const serverNow = await readD1ServerNow(database);
		const result = await runScheduledSyncRetention(database, 10);

		expect(serverNow).toMatch(/^\d{4}-\d{2}-\d{2}T.*Z$/);
		expect(result).toMatchObject({
			changesDeleted: 2,
			receiptsDeleted: 2,
			tombstonesDeleted: 2,
			complete: true
		});
		await expect(
			database.prepare('SELECT COUNT(*) AS count FROM sync_changes').first<{ count: number }>()
		).resolves.toEqual({ count: 0 });
	});

	test('sends a device to bootstrap when an edit was pruned behind a kept deletion', async () => {
		const insertAliceChange = (
			mutationId: string,
			fields: { receivedAt?: string; tombstoneExpiresAt?: string } = {}
		): Promise<number> =>
			insertChange({ audienceKind: 'user', audienceId: 'user_alice', mutationId, ...fields });
		const pullAsAlice = (after: number) =>
			pullUserSync(new D1UserSyncRepository(database), 'user_alice', {
				protocolVersion: 1,
				deviceId: '01990c69-7f00-7000-8000-000000000001',
				audience: { kind: 'user', id: 'user_alice' },
				after,
				limit: 10
			});
		await insertAliceChange('deletion_1', { tombstoneExpiresAt: '2026-09-01T00:00:00.000Z' });
		const lastSeen = await insertAliceChange('deletion_2', {
			tombstoneExpiresAt: '2026-12-01T00:00:00.000Z'
		});
		await insertAliceChange('pruned_edit');
		const latest = await insertAliceChange('recent_edit', {
			receivedAt: '2026-08-21T00:00:00.000Z'
		});
		await insertScope('user', 'user_alice', latest);

		await pruneSyncRetentionBatch(database, {
			audienceKind: 'user',
			now: '2026-08-22T00:00:00.000Z',
			changeCutoff: '2026-05-24T00:00:00.000Z'
		});
		await expect(pullAsAlice(lastSeen)).rejects.toMatchObject({
			_tag: 'SyncBootstrapRequired',
			retainedFloor: latest
		});

		// The first deletion expires while the second is still kept: the floor must not move back.
		await pruneSyncRetentionBatch(database, {
			audienceKind: 'user',
			now: '2026-09-02T00:00:00.000Z',
			changeCutoff: '2026-06-04T00:00:00.000Z'
		});
		await expect(pullAsAlice(lastSeen)).rejects.toMatchObject({
			_tag: 'SyncBootstrapRequired',
			retainedFloor: latest
		});
	});

	test('sends a device to bootstrap when the cleanup runs in the middle of its pull', async () => {
		const seed = async (audienceKind: 'user' | 'household', audienceId: string) => {
			const insert = (mutationId: string, receivedAt?: string) =>
				insertChange({
					audienceKind,
					audienceId,
					mutationId: `${audienceKind}_${mutationId}`,
					receivedAt
				});
			const lastSeen = await insert('last_seen');
			await insert('missed_edit');
			const latest = await insert('recent_edit', '2026-08-21T00:00:00.000Z');
			await insertScope(audienceKind, audienceId, latest);
			return { lastSeen, latest };
		};
		/** The database, with the cleanup finishing right before a pull reads its changes. */
		const cleaningUp = (audienceKind: 'user' | 'household') =>
			({
				prepare: (sql: string) =>
					!sql.includes('SELECT * FROM sync_changes')
						? database.prepare(sql)
						: {
								bind: (...values: unknown[]) => ({
									all: async () => {
										await pruneSyncRetentionBatch(database, {
											audienceKind,
											now: '2026-08-22T00:00:00.000Z',
											changeCutoff: '2026-05-24T00:00:00.000Z'
										});
										return database
											.prepare(sql)
											.bind(...values)
											.all();
									}
								})
							}
			}) as unknown as D1Database;
		const request = {
			protocolVersion: 1,
			deviceId: '01990c69-7f00-7000-8000-000000000001',
			limit: 10
		} as const;

		const user = await seed('user', 'user_alice');
		await expect(
			pullUserSync(new D1UserSyncRepository(cleaningUp('user')), 'user_alice', {
				...request,
				audience: { kind: 'user', id: 'user_alice' },
				after: user.lastSeen
			})
		).rejects.toMatchObject({ _tag: 'SyncBootstrapRequired', retainedFloor: user.latest });

		const household = await seed('household', 'org_family');
		await expect(
			pullHouseholdSync(new D1HouseholdSyncRepository(cleaningUp('household')), 'org_family', {
				...request,
				audience: { kind: 'household', id: 'org_family' },
				after: household.lastSeen
			})
		).rejects.toMatchObject({ _tag: 'SyncBootstrapRequired', retainedFloor: household.latest });
	});

	test('prunes a full scheduled batch within the D1 limit of 100 bound parameters', async () => {
		let sequence = 0;
		for (let index = 0; index < 101; index += 1) {
			sequence = await insertChange({
				audienceKind: 'user',
				audienceId: 'user_alice',
				mutationId: `mutation_${index}`
			});
			await insertExpiringMetadata('user', 'user_alice', sequence, String(index));
		}
		await insertScope('user', 'user_alice', sequence);

		expect(await runScheduledSyncRetention(database)).toMatchObject({
			changesDeleted: 101,
			receiptsDeleted: 101,
			tombstonesDeleted: 101
		});
	});

	test('checks a deleted recipe once, however many versions one check-in keeps', async () => {
		await database.batch([
			database.prepare("INSERT INTO users (workos_user_id) VALUES ('user_alice')"),
			database.prepare("INSERT INTO households (household_id) VALUES ('org_family')"),
			database.prepare(
				`INSERT INTO sync_entity_versions (audience_kind, audience_id, entity_kind, entity_id,
				 conflict_group, revision, last_sequence, winning_occurred_at, winning_origin_device_id,
				 winning_mutation_id) VALUES ('user', 'user_alice', 'recipe', 'recipe', 'deletion', 1, 1,
				 '2026-01-01T00:00:00.000Z', 'device', 'mutation')`
			),
			database.prepare(
				`INSERT INTO meal_check_ins (id, household_id, reporter_user_id, verdict, recipe_version_id)
				 VALUES ('check-in', 'org_family', 'user_alice', 'repeat', 'version 100')`
			)
		]);
		const addVersions = (from: number, to: number) =>
			database
				.prepare(
					`WITH RECURSIVE n(i) AS (SELECT CAST(?1 AS INTEGER) UNION ALL SELECT i + 1 FROM n WHERE i < ?2)
					 INSERT INTO recipe_versions (id, owner_user_id, recipe_id, effective_at, recipe)
					 SELECT 'version ' || i, 'user_alice', 'recipe', printf('%04d', 9999 - i), '{}' FROM n`
				)
				.bind(from, to)
				.run();
		/** How many rows one night reads. */
		const rowsRead = async () => {
			let rows = 0;
			const count = <R extends { meta: { rows_read: number } }>(result: R): R => {
				rows += result.meta.rows_read;
				return result;
			};
			const counting = {
				prepare: (sql: string) => database.prepare(sql),
				batch: async (statements: D1PreparedStatement[]) =>
					(await database.batch(statements)).map((result) => count(result as never))
			} as unknown as D1Database;
			await runScheduledSyncRetention(counting);
			return rows;
		};
		await addVersions(100, 299);
		const few = await rowsRead();
		await addVersions(300, 899);
		const many = await rowsRead();

		// Four times the versions take about four times the reads, and not sixteen times.
		expect(many / few).toBeLessThan(6);
		expect(await database.prepare('SELECT COUNT(*) AS kept FROM recipe_versions').first()).toEqual({
			kept: 800
		});
	});

	test('goes on with the rest when one part of it fails', async () => {
		const sequence = await insertChange({
			audienceKind: 'user',
			audienceId: 'user_alice',
			mutationId: 'old'
		});
		await insertScope('user', 'user_alice', sequence);
		const failing = {
			prepare: (sql: string) => {
				if (sql.includes('meal_check_ins')) throw new Error('D1 stopped this query.');
				return database.prepare(sql);
			},
			batch: (statements: D1PreparedStatement[]) => database.batch(statements)
		} as unknown as D1Database;
		const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);

		const result = await runScheduledSyncRetention(failing);

		expect(result).toMatchObject({ changesDeleted: 1, complete: false });
		expect(error).toHaveBeenCalledWith(expect.stringContaining('forgotten_versions'));
		error.mockRestore();
	});

	test('goes on in one night until nothing is left that is too old', async () => {
		const audiences = [
			['user', 'user_alice'],
			['user', 'user_bob'],
			['household', 'org_family']
		] as const;
		const latest = new Map<string, number>();
		for (let index = 0; index < 8; index += 1) {
			for (const [audienceKind, audienceId] of audiences) {
				const suffix = `${audienceId}_${index}`;
				const sequence = await insertChange({ audienceKind, audienceId, mutationId: suffix });
				await insertExpiringMetadata(audienceKind, audienceId, sequence, suffix);
				latest.set(audienceId, sequence);
			}
		}
		for (const [audienceKind, audienceId] of audiences) {
			await insertScope(audienceKind, audienceId, latest.get(audienceId)!);
		}

		await runScheduledSyncRetention(database, 3);

		for (const table of ['sync_changes', 'sync_mutation_receipts', 'sync_tombstones']) {
			expect((await database.prepare(`SELECT * FROM ${table}`).all()).results).toEqual([]);
		}
		// Every device that missed one of them loads everything again.
		const { results } = await database
			.prepare('SELECT audience_id, earliest_retained_sequence AS floor FROM sync_scope_state')
			.all<{ audience_id: string; floor: number }>();
		expect(new Map(results.map(({ audience_id, floor }) => [audience_id, floor]))).toEqual(latest);
	});
});
