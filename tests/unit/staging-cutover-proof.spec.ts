import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, test } from 'vitest';

import authSlotConfig from '../../playwright.auth-slots.config.ts';
import {
	readStagingProofD1Telemetry,
	stagingProofLogEvent,
	stagingProofTelemetry,
	withStagingProofTelemetry
} from '../../src/lib/server/observability/staging-proof.ts';

import {
	STAGING_CONFIRMATION,
	assertPassingAuthProof,
	assertPassingBillingProof,
	assertPassingBooleanProof,
	buildFreeUseLogQuery,
	classifyPermittedFreeUseCall,
	disposableStripeCustomers,
	disposableStripeSubscriptions,
	disposableWorkOSOrganizations,
	disposableWorkOSUsers,
	evaluateFreeUseLogs,
	fixtureCleanupComplete,
	mergeFixtureIds,
	mergeStripeEventDeliveries,
	pollFreeUseLogs,
	requireCleanupQuiescence,
	selectAuthSlotProjects,
	stableAuthCallback,
	summarizeAuthEvidence,
	summarizeBillingEvidence,
	summarizeBooleanProof,
	validateLiveEnvironment,
	writeSanitizedEvidence
} from '../../scripts/lib/staging-cutover-proof.mjs';

const liveEnvironment = {
	MAAL_STAGING_PROOF_CONFIRM: STAGING_CONFIRMATION,
	MAAL_STAGING_BASE_URL: 'https://staging.maal.test',
	MAAL_STAGING_DEPLOYMENT_LABEL: 'staging-candidate-abc123',
	MAAL_STAGING_DATABASE_NAME: 'maal-staging',
	CLOUDFLARE_ACCOUNT_ID: '0123456789abcdef0123456789abcdef',
	MAAL_STAGING_FIXTURE_FILE: join(tmpdir(), 'maal-proof-private-fixtures.json'),
	MAAL_STAGING_EVIDENCE_FILE: join(tmpdir(), 'maal-proof-private-evidence.json'),
	WORKOS_API_KEY: 'sk_test_workos_secret',
	WORKOS_CLIENT_ID: 'client_staging',
	WORKOS_COOKIE_PASSWORD: 'a'.repeat(32),
	STRIPE_SECRET_KEY: 'sk_test_stripe_secret',
	STRIPE_WEBHOOK_SECRET: 'whsec_staging_secret',
	STRIPE_PRODUCT_ID: 'prod_private',
	BILLING_MAINTENANCE_SECRET: 'private-maintenance-secret'
};

const stagingWrangler = {
	main: 'src/worker.ts',
	compatibility_flags: ['nodejs_compat'],
	assets: { binding: 'ASSETS', directory: '.svelte-kit/cloudflare' },
	observability: {
		enabled: true,
		logs: { head_sampling_rate: 1 },
		traces: { enabled: true, head_sampling_rate: 0.01 }
	},
	env: {
		staging: {
			name: 'maal-staging',
			vars: { MAAL_PROOF_TELEMETRY: 'staging-only' },
			routes: [{ pattern: 'staging.maal.test', custom_domain: true }],
			triggers: { crons: ['17 3 * * *'] },
			ratelimits: [
				{
					name: 'RECIPE_URL_RATE_LIMIT',
					namespace_id: '1002',
					simple: { limit: 10, period: 60 }
				},
				{
					name: 'MCP_CONNECT_RATE_LIMIT',
					namespace_id: '1005',
					simple: { limit: 20, period: 60 }
				},
				{
					name: 'MCP_TOKEN_RATE_LIMIT',
					namespace_id: '1008',
					simple: { limit: 300, period: 60 }
				}
			],
			r2_buckets: [{ binding: 'UGC', bucket_name: 'maal-staging-ugc' }],
			d1_databases: [
				{
					binding: 'DB',
					database_name: 'maal-staging',
					database_id: '123e4567-e89b-42d3-a456-426614174000',
					migrations_dir: 'drizzle'
				}
			]
		}
	}
};

describe('staging cutover proof safety', () => {
	test('fails with every missing live operator input and refuses production providers', async () => {
		const missing = validateLiveEnvironment({}, '/tmp');
		await expect(missing).rejects.toThrow(
			'MAAL_STAGING_PROOF_CONFIRM=create-and-remove-disposable-staging-fixtures'
		);
		await expect(missing).rejects.toThrow('CLOUDFLARE_ACCOUNT_ID');
		await expect(missing).rejects.not.toThrow('MAAL_STAGING_WRANGLER_CONFIG');
		const directory = await mkdtemp(join(tmpdir(), 'maal-staging-proof-'));
		const configPath = join(directory, 'wrangler.jsonc');
		await writeFile(configPath, JSON.stringify(stagingWrangler));
		await expect(
			validateLiveEnvironment({ ...liveEnvironment, CLOUDFLARE_ACCOUNT_ID: 'mia.cx' }, directory)
		).rejects.toThrow('CLOUDFLARE_ACCOUNT_ID must be a 32-character');
		await expect(
			validateLiveEnvironment(
				{ ...liveEnvironment, STRIPE_SECRET_KEY: 'sk_live_forbidden' },
				directory
			)
		).rejects.toThrow('not a test-mode sk_test_ key');
		for (const production of ['https://maal.mia.cx', 'https://maal.is', 'https://www.maal.is']) {
			await expect(
				validateLiveEnvironment(
					{ ...liveEnvironment, MAAL_STAGING_BASE_URL: production },
					directory
				)
			).rejects.toThrow('refuses the production Maal hostname');
		}
	});

	test('returns only safe deployment facts from a complete staging environment', async () => {
		const directory = await mkdtemp(join(tmpdir(), 'maal-staging-proof-'));
		const configPath = join(directory, 'wrangler.jsonc');
		await writeFile(configPath, JSON.stringify(stagingWrangler));
		await expect(validateLiveEnvironment(liveEnvironment, directory)).resolves.toEqual({
			baseUrl: 'https://staging.maal.test',
			authCallbackUrl: 'https://staging.maal.test/api/auth/callback',
			deploymentLabel: 'staging-candidate-abc123',
			databaseName: 'maal-staging',
			wranglerConfigPath: configPath,
			fixturePath: join(tmpdir(), 'maal-proof-private-fixtures.json'),
			evidencePath: join(tmpdir(), 'maal-proof-private-evidence.json'),
			providerModes: { workos: 'staging', stripe: 'test', cloudflare: 'staging' }
		});
	});

	test('validates the committed wrangler.jsonc that deploy and migrations use', async () => {
		await expect(
			validateLiveEnvironment(
				{ ...liveEnvironment, MAAL_STAGING_BASE_URL: 'https://staging.maal.is' },
				resolve('.')
			)
		).resolves.toMatchObject({
			baseUrl: 'https://staging.maal.is',
			wranglerConfigPath: resolve('wrangler.jsonc')
		});
	});

	test('skips WebKit auth-slot projects only on request and names them', () => {
		expect(selectAuthSlotProjects(authSlotConfig.projects, { skipWebkit: false })).toEqual({
			projects: [
				'supplemental-desktop-chromium',
				'supplemental-desktop-firefox',
				'supplemental-linux-webkit',
				'supplemental-ios-webkit-emulation',
				'supplemental-android-chromium-emulation'
			],
			skippedProjects: [],
			skipReason: null
		});
		expect(selectAuthSlotProjects(authSlotConfig.projects, { skipWebkit: true })).toEqual({
			projects: [
				'supplemental-desktop-chromium',
				'supplemental-desktop-firefox',
				'supplemental-android-chromium-emulation'
			],
			skippedProjects: ['supplemental-linux-webkit', 'supplemental-ios-webkit-emulation'],
			skipReason: 'operator-declared-host-cannot-launch-webkit'
		});
	});

	test('rejects unsafe origins and malformed staging Wrangler contracts', async () => {
		const directory = await mkdtemp(join(tmpdir(), 'maal-staging-proof-'));
		const configPath = join(directory, 'wrangler.jsonc');
		await writeFile(configPath, JSON.stringify(stagingWrangler));
		await expect(
			validateLiveEnvironment(
				{ ...liveEnvironment, MAAL_STAGING_BASE_URL: 'https://staging.maal.test/app' },
				directory
			)
		).rejects.toThrow('clean HTTPS staging origin');
		expect(stableAuthCallback('https://staging.maal.test')).toBe(
			'https://staging.maal.test/api/auth/callback'
		);
		await expect(
			validateLiveEnvironment(
				{ ...liveEnvironment, MAAL_STAGING_DATABASE_NAME: 'maal-v1-staging' },
				directory
			)
		).rejects.toThrow('only accepts MAAL_STAGING_DATABASE_NAME=maal-staging');
		await expect(
			validateLiveEnvironment(
				{
					...liveEnvironment,
					MAAL_STAGING_EVIDENCE_FILE: join(directory, 'evidence.json')
				},
				directory
			)
		).rejects.toThrow('must stay outside the repository');

		for (const invalid of [
			{ ...stagingWrangler, main: 'src/wrong.ts' },
			{ ...stagingWrangler, compatibility_flags: [] },
			{ ...stagingWrangler, env: { staging: { ...stagingWrangler.env.staging, name: 'wrong' } } },
			{
				...stagingWrangler,
				env: { staging: { ...stagingWrangler.env.staging, vars: {} } }
			},
			{
				...stagingWrangler,
				env: {
					staging: {
						...stagingWrangler.env.staging,
						vars: { ...stagingWrangler.env.staging.vars, PUBLIC_VALUE: 'sk_test_private' }
					}
				}
			},
			{ ...stagingWrangler, vars: { SAFE_LOOKING_NAME: 'whsec_private' } },
			{
				...stagingWrangler,
				env: { staging: { ...stagingWrangler.env.staging, ratelimits: [] } }
			},
			{
				...stagingWrangler,
				env: {
					staging: {
						...stagingWrangler.env.staging,
						r2_buckets: [{ binding: 'UGC', bucket_name: 'maal-production-ugc' }]
					}
				}
			},
			{
				...stagingWrangler,
				env: {
					staging: {
						...stagingWrangler.env.staging,
						d1_databases: [
							{
								...stagingWrangler.env.staging.d1_databases[0],
								database_id: '00000000-0000-0000-0000-000000000000'
							}
						]
					}
				}
			},
			{
				...stagingWrangler,
				env: { staging: { ...stagingWrangler.env.staging, triggers: { crons: ['* * * * *'] } } }
			},
			{ ...stagingWrangler, assets: { binding: 'WRONG', directory: 'public' } },
			{ ...stagingWrangler, observability: { enabled: false } },
			{ ...stagingWrangler, env: { staging: { ...stagingWrangler.env.staging, routes: [] } } },
			{
				...stagingWrangler,
				env: {
					staging: {
						...stagingWrangler.env.staging,
						routes: [{ pattern: 'other.maal.test', custom_domain: true }]
					}
				}
			}
		]) {
			await writeFile(configPath, JSON.stringify(invalid));
			await expect(validateLiveEnvironment(liveEnvironment, directory)).rejects.toThrow();
		}
	});

	test('allowlists only explicit free-use auth, billing, and admin calls', () => {
		expect(classifyPermittedFreeUseCall('GET', '/api/auth-slots/slot/')).toBe('auth');
		expect(classifyPermittedFreeUseCall('POST', '/api/auth-slots/slot/refresh')).toBe('auth');
		expect(classifyPermittedFreeUseCall('GET', '/api/auth-slots/slot/billing/status')).toBe(
			'billing'
		);
		expect(classifyPermittedFreeUseCall('GET', '/api/auth-slots/slot/households/hh')).toBe('admin');
		expect(classifyPermittedFreeUseCall('POST', '/api/auth-slots/slot/sync/pull')).toBeNull();
		expect(classifyPermittedFreeUseCall('POST', '/mcp')).toBeNull();
		expect(classifyPermittedFreeUseCall('POST', '/api/billing/webhook')).toBeNull();
	});

	test('keeps the private cleanup ledger until every zero-remnant fact passes', () => {
		const complete = {
			workosUserDeleted: true,
			workosOrganizationDeleted: true,
			stripeObjectsDeleted: true,
			d1RowsRemaining: 0
		};
		expect(fixtureCleanupComplete(complete)).toBe(true);
		expect(fixtureCleanupComplete({ ...complete, d1RowsRemaining: null })).toBe(false);
		expect(fixtureCleanupComplete({ ...complete, stripeObjectsDeleted: false })).toBe(false);
		expect(fixtureCleanupComplete(complete, ['d1'])).toBe(false);
	});

	test('recovers fixture IDs after lost WorkOS and Stripe create responses', () => {
		const marker = {
			nonce: 'nonce-proof',
			email: 'maal-cutover+nonce-proof@example.test',
			memberEmail: 'maal-cutover-member+nonce-proof@example.test',
			organizationName: 'Disposable Maal proof nonce-proof'
		};
		const users = disposableWorkOSUsers(
			[
				{
					id: 'user_recovered',
					email: marker.email,
					metadata: { proof: 'staging-cutover', nonce: marker.nonce }
				},
				{
					id: 'user_member',
					email: marker.memberEmail,
					metadata: { proof: 'staging-cutover', nonce: marker.nonce }
				},
				{
					id: 'user_other',
					email: marker.email,
					metadata: { proof: 'different', nonce: marker.nonce }
				}
			],
			marker
		);
		const organizations = disposableWorkOSOrganizations(
			[
				{ id: 'org_recovered', name: marker.organizationName },
				{ id: 'org_other', name: 'Unrelated household' }
			],
			marker
		);
		const customers = disposableStripeCustomers(
			[
				{
					id: 'cus_recovered',
					email: marker.email,
					metadata: { householdId: 'org_recovered', workosUserId: 'user_recovered' }
				},
				{
					id: 'cus_other',
					email: marker.email,
					metadata: { householdId: 'org_other', workosUserId: 'user_recovered' }
				}
			],
			{
				email: marker.email,
				householdIds: organizations.map((item: { id: string }) => item.id),
				userIds: users.map((item: { id: string }) => item.id)
			}
		);
		const subscriptions = disposableStripeSubscriptions(
			[
				{
					id: 'sub_recovered',
					metadata: { householdId: 'org_recovered', workosUserId: 'user_recovered' }
				},
				{
					id: 'sub_other',
					metadata: { householdId: 'org_other', workosUserId: 'user_recovered' }
				}
			],
			{
				householdIds: organizations.map((item: { id: string }) => item.id),
				userIds: users.map((item: { id: string }) => item.id),
				subscriptionIds: []
			}
		);
		expect(
			mergeFixtureIds(
				[],
				users.map((item: { id: string }) => item.id)
			)
		).toEqual(['user_member', 'user_recovered']);
		expect(organizations.map((item: { id: string }) => item.id)).toEqual(['org_recovered']);
		expect(customers.map((item: { id: string }) => item.id)).toEqual(['cus_recovered']);
		expect(subscriptions.map((item: { id: string }) => item.id)).toEqual(['sub_recovered']);
	});

	test('waits for two stable cleanup observations after a delayed Stripe event appears', async () => {
		const fingerprints = ['evt_initial', 'evt_delayed', 'evt_delayed'];
		const attempts: number[] = [];
		await expect(
			requireCleanupQuiescence({
				cycle: async (attempt: number) => {
					attempts.push(attempt);
					return { complete: true, fingerprint: fingerprints[attempt] };
				},
				pause: async () => undefined,
				maxAttempts: 4
			})
		).resolves.toEqual({ complete: true, fingerprint: 'evt_delayed' });
		expect(attempts).toEqual([0, 1, 2]);
	});

	test('does not unlink while the same Stripe event still has a pending webhook', async () => {
		const pendingWebhooks = [1, 0, 0];
		const observations: Array<{ complete: boolean; fingerprint: string }> = [];
		let deliveries: Array<{ id: string; pendingWebhooks: number | null }> = [];
		await requireCleanupQuiescence({
			cycle: async (attempt: number) => {
				deliveries = mergeStripeEventDeliveries(deliveries, [
					{ id: 'evt_cancellation', pending_webhooks: pendingWebhooks[attempt] }
				]);
				const observation = {
					complete: deliveries.every((event) => event.pendingWebhooks === 0),
					fingerprint: JSON.stringify(deliveries)
				};
				observations.push(observation);
				return observation;
			},
			pause: async () => undefined,
			maxAttempts: 4
		});
		const ledgerUnlinkedAfterObservation = observations.length;

		expect(observations[0]).toEqual({
			complete: false,
			fingerprint: '[{"id":"evt_cancellation","pendingWebhooks":1}]'
		});
		expect(observations).toHaveLength(3);
		expect(ledgerUnlinkedAfterObservation).toBe(3);
	});

	test('emits staging-only per-request D1-open telemetry without buffering the response', async () => {
		const prepare = () => 'statement';
		const environment = {
			DB: { prepare },
			MAAL_PROOF_TELEMETRY: 'staging-only'
		} as unknown as Env & { MAAL_PROOF_TELEMETRY: string };
		const telemetry = stagingProofTelemetry(
			new Request('https://staging.maal.test/api/auth-slots/slot/', {
				headers: { 'x-maal-proof-trace': 'candidate-abc' }
			}),
			environment
		);
		expect(telemetry?.evidence.d1Opened).toBe(false);
		expect(telemetry?.environment.DB.prepare('SELECT 1')).toBe('statement');
		expect(telemetry?.evidence.d1Opened).toBe(true);
		const response = withStagingProofTelemetry(new Response('streamed'), telemetry!.evidence);
		expect(readStagingProofD1Telemetry(response.headers)).toBe(true);
		expect(await response.text()).toBe('streamed');
		expect(
			stagingProofTelemetry(
				new Request('https://staging.maal.test/api/test', {
					headers: { 'x-maal-proof-trace': 'candidate-abc' }
				}),
				{ ...environment, MAAL_PROOF_TELEMETRY: undefined }
			)
		).toBeNull();
	});

	test('traces native document navigations with a staging-only proof cookie', () => {
		const environment = {
			DB: { prepare: () => 'statement' },
			MAAL_PROOF_TELEMETRY: 'staging-only'
		} as unknown as Env & { MAAL_PROOF_TELEMETRY: string };
		for (const path of ['/api/auth-slots/slot/authorize', '/api/auth/callback', '/', '/mcp']) {
			const request = new Request(`https://staging.maal.test${path}`, {
				headers: { cookie: 'unrelated=value; maal_proof_trace=native-target-123' }
			});
			const telemetry = stagingProofTelemetry(request, environment);
			expect(telemetry?.label).toBe('native-target-123');
			expect(telemetry?.evidence.d1Opened).toBe(false);
			telemetry?.environment.DB.prepare('SELECT 1');
			expect(telemetry?.evidence.d1Opened).toBe(true);
			expect(
				stagingProofTelemetry(request, { ...environment, MAAL_PROOF_TELEMETRY: undefined })
			).toBeNull();
		}
		for (const cookie of ['', 'maal_proof_trace=bad/label', 'other_maal_proof_trace=valid']) {
			expect(
				stagingProofTelemetry(
					new Request('https://staging.maal.test/api/auth/callback', { headers: { cookie } }),
					environment
				)
			).toBeNull();
		}
	});

	test('allowlists provider evidence and writes a new private file', async () => {
		const auth = summarizeAuthEvidence({
			result: 'passed',
			aliceUserId: 'user_private',
			aliceSessionId: 'session_private',
			sealedSession: 'cookie_private',
			aliceCookieBytes: 2200,
			bobCookieBytes: 2210,
			bobSurvivedAliceRefresh: true,
			bobSurvivedAliceRevocation: true,
			cleanup: { attempted: 2, verifiedDeleted: 2, remainingDisposableUsers: 0 }
		});
		const billing = summarizeBillingEvidence({
			result: 'passed',
			mode: { stripe: 'test', workos: 'staging' },
			fixtures: { customer: 'cus_private' },
			checks: { trialCreated: true, refundCreated: true },
			cleanup: { attempted: 10, failed: ['secret provider error'] }
		});
		const runtime = summarizeBooleanProof({
			result: 'passed',
			checks: { paidSyncConverged: true },
			cleanup: { d1RowsRemaining: 0, workosUserDeleted: true, rawId: 'org_private' },
			observed: { unpermittedRemoteCallCount: 0, rawUrl: 'https://private.example' },
			secret: 'mk_private'
		});
		const directory = await mkdtemp(join(tmpdir(), 'maal-staging-proof-'));
		const evidenceDirectory = join(directory, 'private');
		await mkdir(evidenceDirectory, { mode: 0o700 });
		const path = join(evidenceDirectory, 'evidence.json');
		await writeSanitizedEvidence(path, { auth, billing, runtime });
		const encoded = await readFile(path, 'utf8');
		expect(encoded).not.toMatch(
			/user_private|session_private|cookie_private|cus_private|provider error/
		);
		expect(JSON.parse(encoded)).toEqual({
			auth: {
				result: 'passed',
				aliceCookieBytes: 2200,
				bobCookieBytes: 2210,
				aliceSurvivedBobLogin: null,
				bobSurvivedAliceRefresh: true,
				bobSurvivedAliceRevocation: true,
				cleanup: {
					attempted: 2,
					verifiedDeleted: 2,
					remainingDisposableUsers: 0,
					failedCount: 0,
					verifiedAtUtc: null
				}
			},
			billing: {
				result: 'passed',
				mode: { stripe: 'test', workos: 'staging' },
				checks: { trialCreated: true, refundCreated: true },
				cleanup: {
					attempted: 10,
					verifiedDeleted: null,
					remainingDisposableUsers: null,
					failedCount: 1,
					verifiedAtUtc: null
				}
			},
			runtime: {
				result: 'passed',
				checks: { paidSyncConverged: true },
				cleanup: { d1RowsRemaining: 0, workosUserDeleted: true },
				observed: { unpermittedRemoteCallCount: 0 }
			}
		});
		await expect(writeSanitizedEvidence(path, { result: 'overwrite' })).rejects.toThrow();
	});

	test('rejects passed labels when checks or cleanup are incomplete', () => {
		const cleanProvider = {
			failedCount: 0,
			attempted: 2,
			verifiedDeleted: 2,
			remainingDisposableUsers: 0
		};
		expect(() =>
			assertPassingAuthProof('auth', { result: 'passed', retained: true, cleanup: cleanProvider }, [
				'retained'
			])
		).not.toThrow();
		expect(() =>
			assertPassingAuthProof(
				'auth',
				{ result: 'passed', retained: false, cleanup: cleanProvider },
				['retained']
			)
		).toThrow('did not prove retained');
		expect(() =>
			assertPassingBillingProof('billing', {
				result: 'passed',
				checks: { lifecycle: true },
				cleanup: { failedCount: 1 }
			})
		).toThrow('did not clean up');
		expect(() =>
			assertPassingBooleanProof('runtime', {
				result: 'passed',
				checks: { converged: true },
				cleanup: { d1RowsRemaining: 1 }
			})
		).toThrow('did not clean up');
	});
});

describe('free-use Workers Logs proof', () => {
	const run = { deploymentLabel: 'candidate-abc', proofRun: 'free-use-run-1' };

	// One event in the Workers Observability `events` view shape, as the Cloudflare API returns it.
	const logEvent = (source: unknown, id: string) => ({
		$metadata: { id, service: 'maal-staging', trigger: 'GET /menu', message: 'redacted' },
		$workers: {
			eventType: 'fetch',
			outcome: 'ok',
			requestId: `request-${id}`,
			scriptName: 'maal-staging'
		},
		dataset: 'cloudflare-workers',
		source,
		timestamp: 1_795_000_000_000
	});
	const queryResponse = (...events: unknown[]) => ({
		success: true,
		errors: [],
		messages: [{ message: 'Successful request' }],
		result: { events: { count: events.length, events } }
	});
	const proofEvent = (routeClass: string, d1Opened: unknown, proofRun = run.proofRun) => ({
		event: 'staging_proof_request',
		proofLabel: run.deploymentLabel,
		proofRun,
		routeClass,
		d1Opened
	});

	test('the Worker logs the run label and route class but no path', () => {
		const environment = {
			DB: { prepare: () => 'statement' },
			MAAL_PROOF_TELEMETRY: 'staging-only'
		} as unknown as Env & { MAAL_PROOF_TELEMETRY: string };
		const request = (path: string, method: string, proofRun: string) =>
			new Request(`https://staging.maal.test${path}`, {
				method,
				headers: { 'x-maal-proof-trace': run.deploymentLabel, 'x-maal-proof-run': proofRun }
			});
		const billing = request('/api/auth-slots/slot-1/billing/status', 'GET', run.proofRun);
		const billingTelemetry = stagingProofTelemetry(billing, environment)!;
		billingTelemetry.environment.DB.prepare('SELECT 1');
		expect(stagingProofLogEvent(billing, billingTelemetry)).toEqual({
			event: 'staging_proof_request',
			proofLabel: 'candidate-abc',
			proofRun: 'free-use-run-1',
			routeClass: 'billing',
			d1Opened: true
		});
		const page = request('/menu?household=hh-1', 'GET', 'bad/run');
		expect(stagingProofLogEvent(page, stagingProofTelemetry(page, environment)!)).toEqual({
			event: 'staging_proof_request',
			proofLabel: 'candidate-abc',
			proofRun: null,
			routeClass: 'content',
			d1Opened: false
		});
	});

	test('queries only this run’s proof events from just before the run, without saving the query', () => {
		expect(
			buildFreeUseLogQuery({
				...run,
				startedAt: '2026-11-18T10:00:00.000Z',
				now: 1_795_000_000_000
			})
		).toEqual({
			queryId: 'maal-staging-free-use-free-use-run-1',
			dry: true,
			view: 'events',
			limit: 2000,
			timeframe: { from: Date.parse('2026-11-18T09:59:00.000Z'), to: 1_795_000_000_000 },
			parameters: {
				filterCombination: 'and',
				filters: [
					{ key: 'event', operation: 'eq', type: 'string', value: 'staging_proof_request' },
					{ key: 'proofLabel', operation: 'eq', type: 'string', value: 'candidate-abc' },
					{ key: 'proofRun', operation: 'eq', type: 'string', value: 'free-use-run-1' }
				]
			}
		});
	});

	test.each([
		{
			reason: 'billing and admin may open D1, and another run’s content open is not this run’s',
			events: [
				logEvent(proofEvent('content', false), 'a'),
				logEvent(proofEvent('auth', false), 'b'),
				logEvent(proofEvent('billing', true), 'c'),
				logEvent(JSON.stringify(proofEvent('admin', true)), 'd'),
				logEvent(proofEvent('content', true, 'free-use-run-0'), 'e')
			],
			tracedRequestCount: 4,
			result: 'passed',
			failed: [],
			counts: {
				eventCount: 4,
				contentD1OpenCount: 0,
				authD1OpenCount: 0,
				billingAdminD1OpenCount: 2
			}
		},
		{
			reason: 'free use that never invoked the Worker logs nothing and passes',
			events: [],
			tracedRequestCount: 0,
			result: 'passed',
			failed: [],
			counts: {
				eventCount: 0,
				contentD1OpenCount: 0,
				authD1OpenCount: 0,
				billingAdminD1OpenCount: 0
			}
		},
		{
			reason: 'a content route opened D1',
			events: [logEvent(proofEvent('content', true), 'a')],
			tracedRequestCount: 1,
			result: 'failed',
			failed: ['zeroContentD1Opens'],
			counts: {
				eventCount: 1,
				contentD1OpenCount: 1,
				authD1OpenCount: 0,
				billingAdminD1OpenCount: 0
			}
		},
		{
			reason: 'an auth route opened D1',
			events: [logEvent(proofEvent('auth', true), 'a')],
			tracedRequestCount: 1,
			result: 'failed',
			failed: ['zeroAuthD1Opens'],
			counts: {
				eventCount: 1,
				contentD1OpenCount: 0,
				authD1OpenCount: 1,
				billingAdminD1OpenCount: 0
			}
		},
		{
			reason: 'an event without a D1 boolean fails closed',
			events: [logEvent(proofEvent('content', undefined), 'a')],
			tracedRequestCount: 1,
			result: 'failed',
			failed: ['zeroContentD1Opens'],
			counts: {
				eventCount: 1,
				contentD1OpenCount: 1,
				authD1OpenCount: 0,
				billingAdminD1OpenCount: 0
			}
		},
		{
			reason: 'Workers Logs holds fewer events than the browser saw traced responses',
			events: [logEvent(proofEvent('content', false), 'a')],
			tracedRequestCount: 2,
			result: 'failed',
			failed: ['allTracedRequestsLogged'],
			counts: {
				eventCount: 1,
				contentD1OpenCount: 0,
				authD1OpenCount: 0,
				billingAdminD1OpenCount: 0
			}
		}
	])('judges a run: $reason', ({ events, tracedRequestCount, result, failed, counts }) => {
		const evaluation = evaluateFreeUseLogs(queryResponse(...events), {
			...run,
			tracedRequestCount
		});
		expect(evaluation.result).toBe(result);
		expect(
			Object.entries(evaluation.checks)
				.filter(([, passed]) => !passed)
				.map(([name]) => name)
		).toEqual(failed);
		expect(evaluation.observed).toEqual({ tracedRequestCount, ...counts });
	});

	test('waits a bounded time for log ingestion and stops early on a D1 open', async () => {
		const late = [
			queryResponse(),
			queryResponse(logEvent(proofEvent('content', false), 'a')),
			queryResponse(
				logEvent(proofEvent('content', false), 'a'),
				logEvent(proofEvent('billing', true), 'b')
			)
		];
		const pauses: number[] = [];
		const ingested = await pollFreeUseLogs({
			query: async () => late.shift(),
			pause: async (attempt: number) => void pauses.push(attempt),
			run: { ...run, tracedRequestCount: 2 }
		});
		expect(ingested.result).toBe('passed');
		expect(ingested.observed.pollAttempts).toBe(3);
		expect(pauses).toEqual([1, 2]);

		const neverIngested = await pollFreeUseLogs({
			query: async () => queryResponse(),
			pause: async () => {},
			run: { ...run, tracedRequestCount: 1 },
			maxAttempts: 4
		});
		expect(neverIngested.result).toBe('failed');
		expect(neverIngested.observed.pollAttempts).toBe(4);

		const opened = await pollFreeUseLogs({
			query: async () => queryResponse(logEvent(proofEvent('content', true), 'a')),
			pause: async () => {},
			run: { ...run, tracedRequestCount: 2 }
		});
		expect(opened.checks.zeroContentD1Opens).toBe(false);
		expect(opened.observed.pollAttempts).toBe(1);
	});
});
