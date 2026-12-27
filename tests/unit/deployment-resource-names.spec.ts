import { readFile } from 'node:fs/promises';

import { describe, expect, test } from 'vitest';

const readJson = async (path: string) => JSON.parse(await readFile(path, 'utf8'));

describe('Cloudflare deployment resource names', () => {
	test('documents inspection and in-place migration instead of versioned replacement D1 databases', async () => {
		const [runbook, architecture, foundation] = await Promise.all([
			readFile('docs/operations/staging-cutover.md', 'utf8'),
			readFile('docs/architecture/local-first-rewrite-spec.md', 'utf8'),
			readFile('docs/architecture/foundation.md', 'utf8')
		]);

		for (const document of [runbook, architecture, foundation]) {
			expect(document).not.toMatch(/maal-v\d+-(?:local|staging|production)/);
		}
		expect(runbook).not.toMatch(/wrangler d1 create maal-/);
		expect(runbook).toContain('wrangler d1 info maal-staging');
		expect(runbook).toContain('wrangler d1 migrations apply maal-staging');
		expect(runbook).toContain('wrangler d1 info maal-prod');
		expect(runbook).toContain('wrangler d1 migrations apply maal-prod');
		expect(architecture).toMatch(
			/Future application and\s+schema versions migrate these databases in place/
		);
		expect(foundation).toMatch(
			/never create a replacement D1 database for an application or schema version/
		);
	});

	test('migrates each long-lived D1 database in place', async () => {
		const packageJson = await readJson('package.json');

		expect({
			local: packageJson.scripts?.['db:migrate:local'],
			staging: packageJson.scripts?.['db:migrate:staging'],
			production: packageJson.scripts?.['db:migrate:production']
		}).toEqual({
			local: 'wrangler d1 migrations apply maal-local --local',
			staging: 'wrangler d1 migrations apply maal-staging --remote --env staging',
			production: 'wrangler d1 migrations apply maal-prod --remote --env production'
		});
	});

	test('binds every environment to its long-lived Worker and D1 database', async () => {
		const config = await readJson('wrangler.jsonc');

		expect({ worker: config.name, database: config.d1_databases?.[0] }).toEqual({
			worker: 'maal-local',
			database: {
				binding: 'DB',
				database_name: 'maal-local',
				database_id: 'local',
				migrations_dir: 'drizzle'
			}
		});
		expect({
			worker: config.env?.staging?.name,
			database: config.env?.staging?.d1_databases?.[0]
		}).toEqual({
			worker: 'maal-staging',
			database: {
				binding: 'DB',
				database_name: 'maal-staging',
				database_id: 'c843aee2-d94c-4f9f-b26c-02deea38b86a',
				migrations_dir: 'drizzle'
			}
		});
		expect({
			worker: config.env?.production?.name,
			database: config.env?.production?.d1_databases?.[0]
		}).toEqual({
			worker: 'maal',
			database: {
				binding: 'DB',
				database_name: 'maal-prod',
				database_id: 'd498dfad-9b1f-4f35-9327-441f85a97741',
				migrations_dir: 'drizzle'
			}
		});
		expect(
			[config, config.env?.staging, config.env?.production].map(
				(environment) => environment?.r2_buckets
			)
		).toEqual([
			[{ binding: 'UGC', bucket_name: 'maal-local-ugc' }],
			[{ binding: 'UGC', bucket_name: 'maal-staging-ugc' }],
			[{ binding: 'UGC', bucket_name: 'maal-production-ugc' }]
		]);
	});

	test('keeps the rewrite runtime settings while changing resource identity', async () => {
		const config = await readJson('wrangler.jsonc');

		expect(config.main).toBe('src/worker.ts');
		expect(config.assets).toEqual({
			binding: 'ASSETS',
			directory: '.svelte-kit/cloudflare'
		});
		expect(config.triggers).toEqual({ crons: ['17 3 * * *'] });
		expect(config.observability).toEqual({
			enabled: true,
			// Invocation logs would keep an MCP key that is sent in a header with an unusual name.
			logs: { head_sampling_rate: 1, invocation_logs: false },
			traces: { enabled: true, head_sampling_rate: 0.01 }
		});
		// Each environment counts on its own, so no two limits share a namespace.
		const rateLimits = (recipe: string, connect: string, token: string) => [
			{
				name: 'RECIPE_URL_RATE_LIMIT',
				namespace_id: recipe,
				simple: { limit: 10, period: 60 }
			},
			{
				name: 'MCP_CONNECT_RATE_LIMIT',
				namespace_id: connect,
				simple: { limit: 20, period: 60 }
			},
			{
				name: 'MCP_TOKEN_RATE_LIMIT',
				namespace_id: token,
				simple: { limit: 300, period: 60 }
			}
		];
		expect(config.ratelimits).toEqual(rateLimits('1001', '1004', '1007'));
		expect(config.env.staging).toMatchObject({
			vars: { MAAL_PROOF_TELEMETRY: 'staging-only' },
			triggers: { crons: ['17 3 * * *'] },
			ratelimits: rateLimits('1002', '1005', '1008')
		});
		expect(config.env.production).toMatchObject({
			triggers: { crons: ['17 3 * * *'] },
			ratelimits: rateLimits('1003', '1006', '1009')
		});
	});

	test('uses the local Worker identity for the SvelteKit build adapter', async () => {
		const config = await readJson('wrangler.sveltekit.jsonc');

		expect(config).toMatchObject({
			name: 'maal-local',
			main: '.svelte-kit/cloudflare/_worker.js',
			assets: { binding: 'ASSETS', directory: '.svelte-kit/cloudflare' }
		});
	});
});
