import {
	Client,
	StreamableHTTPClientTransport,
	UnauthorizedError,
	type OAuthClientProvider,
	type StoredOAuthClientInformation,
	type StoredOAuthTokens
} from '@modelcontextprotocol/client';
import type { Miniflare } from 'miniflare';
import { createHash } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';

import { overwriteGetLocale } from '$lib/paraglide/runtime.js';
import type { LiveWorkOSMembership } from '$lib/server/auth-slots/adapter.js';

import {
	MCP_TEST_HOUSEHOLD,
	MCP_TEST_NOW,
	MCP_TEST_PERMISSIONS,
	MCP_TEST_USER,
	createMcpTestDatabase,
	mcpTestIdentity,
	seedMcpHousehold
} from './mcp-test-helpers.js';

const ORIGIN = 'https://maal.test';
const SECOND_HOUSEHOLD = 'org_cabin';
const CLIENT_DOCUMENT_URL = 'https://agent.example/oauth/client.json';
const CALLBACK = 'https://agent.example/callback';
const VERIFIER = 'v'.repeat(64);
const CHALLENGE = createHash('sha256').update(VERIFIER).digest('base64url');
const SIGNED_IN_AS = { id: MCP_TEST_USER, email: 'alice@example.test' };

const workos = vi.hoisted(() => ({
	memberships: [] as unknown[],
	exchangeCode: vi.fn(),
	revoke: vi.fn()
}));

vi.mock('$lib/server/auth-slots/index.js', async (importOriginal) => ({
	...(await importOriginal<typeof import('$lib/server/auth-slots/index.js')>()),
	authSlotAdapterFor: () => ({
		authorizationUrl: ({ state }: { state: string }) =>
			`https://workos.example/sign-in?state=${encodeURIComponent(state)}`,
		exchangeCode: workos.exchangeCode,
		// The session of a profile in these tests is the ID of who it belongs to.
		authenticate: async (session: string) => ({ authenticated: true, user: { id: session } }),
		revoke: workos.revoke,
		listActiveMemberships: async () => workos.memberships
	})
}));

const { answerOAuthClient } = await import('$lib/server/mcp/oauth/endpoints.js');
const { isRegisteredRedirect } = await import('$lib/server/mcp/oauth/redirects.js');
const { purgeEndedMcpSignIns } = await import('$lib/server/mcp/oauth/tokens.js');
const { handle } = await import('../../src/hooks.server.js');
const { handleMcpPost, McpKeyRepository, MAAL_API_SCOPES } =
	await import('$lib/server/mcp/index.js');
const { requestAccountDeletion } = await import('$lib/server/account-deletion/index.js');
const authorizePage = await import('../../src/routes/authorize/+page.server.js');
const consentPage = await import('../../src/routes/authorize/[request]/+page.server.js');
const signInCallback = await import('../../src/routes/api/auth/callback/+server.js');
const ownClients = await import('../../src/routes/api/auth-slots/[slot]/mcp-clients/+server.js');

let miniflare: Miniflare;
let database: D1Database;
let documents: Map<string, () => Response>;
let documentRequests: string[];
let allowed: boolean;
let cookiePassword: string;

const membership = (householdId: string): LiveWorkOSMembership => ({
	membershipId: `membership_${householdId}`,
	householdId,
	householdName: householdId === MCP_TEST_HOUSEHOLD ? 'Family' : 'Cabin',
	roleSlug: 'admin',
	permissions: MCP_TEST_PERMISSIONS
});

const environment = (): Env =>
	({
		DB: database,
		WORKOS_API_KEY: 'sk_test_workos',
		WORKOS_CLIENT_ID: 'client_workos',
		WORKOS_COOKIE_PASSWORD: cookiePassword,
		RECIPE_URL_RATE_LIMIT: { limit: async () => ({ success: true }) },
		MCP_CONNECT_RATE_LIMIT: { limit: async () => ({ success: allowed }) },
		MCP_TOKEN_RATE_LIMIT: { limit: async () => ({ success: allowed }) }
	}) as unknown as Env;

/** Sends a client's own request the way the Worker does. */
const maal = async (request: Request): Promise<Response> => {
	const answer = await answerOAuthClient(request, environment(), new Date().toISOString());
	if (answer) return answer;
	if (new URL(request.url).pathname !== '/mcp') return new Response(null, { status: 404 });
	if (request.method !== 'POST') return new Response(null, { status: 405 });
	const headers = new Headers(request.headers);
	headers.set('host', new URL(request.url).host);
	return handleMcpPost({
		request: new Request(request, { headers }),
		environment: environment(),
		identity: mcpTestIdentity(() =>
			[MCP_TEST_HOUSEHOLD, SECOND_HOUSEHOLD].map((householdId) => ({
				householdId,
				userId: MCP_TEST_USER,
				displayName: 'Alice',
				roleSlug: 'admin'
			}))
		)
	});
};

type Outcome =
	| { readonly kind: 'page'; readonly data: Record<string, unknown> }
	| { readonly kind: 'redirect'; readonly location: URL }
	| { readonly kind: 'refused'; readonly status: number; readonly message: string }
	| { readonly kind: 'form-problem'; readonly problem: string };

/** One browser: it keeps its cookies and opens Maal's pages. */
const openBrowser = () => {
	const jar = new Map<string, string>();
	const event = (url: URL, params: Record<string, string>, form?: URLSearchParams) =>
		({
			url,
			params,
			request: new Request(url, form ? { method: 'POST', body: form } : {}),
			platform: { env: environment() },
			getClientAddress: () => '203.0.113.9',
			cookies: {
				get: (name: string) => jar.get(name),
				set: (name: string, value: string) => jar.set(name, value),
				delete: (name: string) => jar.delete(name)
			}
		}) as never;
	const settle = async (page: () => unknown): Promise<Outcome> => {
		try {
			const data = (await page()) as { status?: number; data?: { problem: string } };
			return data.data?.problem
				? { kind: 'form-problem', problem: data.data.problem }
				: { kind: 'page', data: data as Record<string, unknown> };
		} catch (cause) {
			const thrown = cause as { status: number; location?: string; body?: { message: string } };
			if (thrown.location) {
				return { kind: 'redirect', location: new URL(thrown.location, ORIGIN) };
			}
			if (!thrown.body) throw cause;
			return { kind: 'refused', status: thrown.status, message: thrown.body.message };
		}
	};
	const requestId = (url: URL) => url.pathname.split('/')[2]!;
	return {
		jar,
		open: (url: URL) => settle(() => authorizePage.load(event(url, {}))),
		signIn: (workosUrl: URL) =>
			settle(() => {
				const url = new URL('/api/auth/callback?code=workos-code', ORIGIN);
				url.searchParams.set('state', workosUrl.searchParams.get('state')!);
				return signInCallback.GET(event(url, {}));
			}),
		consent: (url: URL) => settle(() => consentPage.load(event(url, { request: requestId(url) }))),
		submit: (url: URL, action: 'connect' | 'cancel', fields: [string, string][] = []) =>
			settle(() =>
				consentPage.actions[action]!(
					event(url, { request: requestId(url) }, new URLSearchParams(fields))
				)
			)
	};
};

const redirectOf = (outcome: Outcome): URL => {
	if (outcome.kind !== 'redirect') throw new Error(`Not a redirect: ${JSON.stringify(outcome)}`);
	return outcome.location;
};

const authorizeUrl = (overrides: Record<string, string | null> = {}): URL => {
	const url = new URL('/authorize', ORIGIN);
	const parameters: Record<string, string | null> = {
		response_type: 'code',
		client_id: CLIENT_DOCUMENT_URL,
		redirect_uri: CALLBACK,
		code_challenge: CHALLENGE,
		code_challenge_method: 'S256',
		resource: `${ORIGIN}/mcp`,
		state: 'client-state',
		...overrides
	};
	for (const [name, value] of Object.entries(parameters)) {
		if (value !== null) url.searchParams.set(name, value);
	}
	return url;
};

/** Signs in and answers the consent page. Returns where the browser goes next. */
const connect = async (
	url: URL,
	choice: { access?: string; households?: string[] } = {}
): Promise<URL> => {
	const browser = openBrowser();
	const consent = redirectOf(await browser.signIn(redirectOf(await browser.open(url))));
	return redirectOf(
		await browser.submit(consent, 'connect', [
			['access', choice.access ?? 'read'],
			...(choice.households ?? [MCP_TEST_HOUSEHOLD]).map((id): [string, string] => [
				'household',
				id
			])
		])
	);
};

const post = (path: string, form: Record<string, string>, headers: Record<string, string> = {}) =>
	maal(
		new Request(`${ORIGIN}${path}`, {
			method: 'POST',
			headers: { 'content-type': 'application/x-www-form-urlencoded', ...headers },
			body: new URLSearchParams(form).toString()
		})
	);

interface Tokens {
	access_token: string;
	refresh_token: string;
	scope: string;
	expires_in: number;
}

const tradeCode = (code: string, overrides: Record<string, string> = {}) =>
	post('/token', {
		grant_type: 'authorization_code',
		code,
		client_id: CLIENT_DOCUMENT_URL,
		redirect_uri: CALLBACK,
		code_verifier: VERIFIER,
		resource: `${ORIGIN}/mcp`,
		...overrides
	});

const connectForTokens = async (choice?: Parameters<typeof connect>[1]): Promise<Tokens> => {
	const code = (await connect(authorizeUrl(), choice)).searchParams.get('code')!;
	return (await tradeCode(code)).json() as Promise<Tokens>;
};

const refresh = (refreshToken: string, overrides: Record<string, string> = {}) =>
	post('/token', {
		grant_type: 'refresh_token',
		refresh_token: refreshToken,
		client_id: CLIENT_DOCUMENT_URL,
		...overrides
	});

/** Uses a credential on the MCP endpoint, like an agent that lists Maal's tools. */
const useMcp = (
	credential: string,
	origin = ORIGIN,
	sent: Record<string, string> = { authorization: `Bearer ${credential}` }
) =>
	maal(
		new Request(`${origin}/mcp`, {
			method: 'POST',
			headers: {
				...sent,
				'content-type': 'application/json',
				accept: 'application/json, text/event-stream',
				'mcp-protocol-version': '2025-06-18'
			},
			body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} })
		})
	);

/** Manages OAuth clients the way the settings do, signed in as `userId`. */
const manageClients = async (
	method: 'GET' | 'POST' | 'DELETE',
	body?: unknown,
	userId = MCP_TEST_USER
): Promise<Response> =>
	ownClients[method]({
		request: new Request(`${ORIGIN}/api/auth-slots/slot/mcp-clients`, {
			method,
			...(body === undefined ? {} : { body: JSON.stringify(body) })
		}),
		platform: { env: environment() },
		params: { slot: 'a'.repeat(32) },
		cookies: { get: () => userId }
	} as never);

const createOwnClient = async () =>
	(await (await manageClients('POST', { name: 'My agent', redirectUris: [CALLBACK] })).json()) as {
		secret: string;
		client: { id: string };
	};

const advance = (milliseconds: number) => vi.setSystemTime(Date.now() + milliseconds);

const databaseText = async (): Promise<string> => {
	const tables = ['mcp_keys', 'mcp_oauth_clients', 'mcp_oauth_tokens'];
	const rows = await Promise.all(
		tables.map((table) => database.prepare(`SELECT * FROM ${table}`).all())
	);
	return JSON.stringify(rows.map(({ results }) => results));
};

beforeAll(async () => {
	overwriteGetLocale(() => 'en');
	({ miniflare, database } = await createMcpTestDatabase());
});

afterAll(() => miniflare.dispose());

beforeEach(async () => {
	vi.useFakeTimers({ toFake: ['Date'] });
	vi.setSystemTime(new Date(MCP_TEST_NOW));
	// Deleting people and households also deletes their memberships, plans, and connections.
	await database.batch(
		['users', 'households', 'mcp_oauth_clients', 'account_deletion_requests'].map((table) =>
			database.prepare(`DELETE FROM ${table}`)
		)
	);
	await seedMcpHousehold(database);
	await seedMcpHousehold(database, { householdId: SECOND_HOUSEHOLD });
	workos.memberships = [membership(MCP_TEST_HOUSEHOLD), membership(SECOND_HOUSEHOLD)];
	workos.exchangeCode.mockReset().mockResolvedValue({
		authenticated: true,
		sealedSession: 'sealed',
		sessionId: 'session_alice',
		organizationId: null,
		user: { ...SIGNED_IN_AS, firstName: null, lastName: null, profilePictureUrl: null }
	});
	allowed = true;
	cookiePassword = 'p'.repeat(32);
	documentRequests = [];
	documents = new Map([
		[
			CLIENT_DOCUMENT_URL,
			() =>
				Response.json({
					client_id: CLIENT_DOCUMENT_URL,
					client_name: 'Kitchen agent',
					redirect_uris: [CALLBACK, 'http://127.0.0.1/callback']
				})
		]
	]);
	vi.stubGlobal('fetch', async (input: URL | string, init?: RequestInit) => {
		documentRequests.push(String(input));
		expect(init?.redirect).toBe('manual');
		return documents.get(String(input))?.() ?? new Response(null, { status: 404 });
	});
});

afterEach(() => {
	vi.unstubAllGlobals();
	vi.useRealTimers();
});

/** The official SDK's client side: it remembers what Maal gave it, and hands sign-in to a browser. */
const sdkProvider = (options: { metadataUrl?: string; redirect: string }) => {
	const memory: {
		client?: StoredOAuthClientInformation;
		tokens?: StoredOAuthTokens;
		verifier?: string;
		opened?: URL;
	} = {};
	const provider: OAuthClientProvider = {
		redirectUrl: options.redirect,
		...(options.metadataUrl ? { clientMetadataUrl: options.metadataUrl } : {}),
		clientMetadata: {
			client_name: 'Terminal agent',
			redirect_uris: [options.redirect],
			token_endpoint_auth_method: 'none',
			grant_types: ['authorization_code', 'refresh_token'],
			response_types: ['code']
		},
		state: () => 'sdk-state',
		clientInformation: () => memory.client,
		saveClientInformation: (client) => void (memory.client = client),
		tokens: () => memory.tokens,
		saveTokens: (tokens) => void (memory.tokens = tokens),
		redirectToAuthorization: (url) => void (memory.opened = url),
		saveCodeVerifier: (verifier) => void (memory.verifier = verifier),
		codeVerifier: () => memory.verifier!
	};
	return { memory, provider };
};

describe('connecting an agent with only the MCP address', () => {
	test.each([
		['its own metadata document', CLIENT_DOCUMENT_URL, CALLBACK],
		['the older registration', undefined, 'http://127.0.0.1:41234/callback']
	])('the official client signs in with %s', async (_name, metadataUrl, redirect) => {
		const { memory, provider } = sdkProvider({
			redirect,
			...(metadataUrl ? { metadataUrl } : {})
		});
		const transport = () =>
			new StreamableHTTPClientTransport(new URL(`${ORIGIN}/mcp`), {
				authProvider: provider,
				fetch: (input, init) => maal(new Request(input, init))
			});
		const first = transport();
		await expect(new Client({ name: 'agent', version: '1' }).connect(first)).rejects.toThrow(
			UnauthorizedError
		);

		const browser = openBrowser();
		const consent = redirectOf(
			await browser.signIn(redirectOf(await browser.open(memory.opened!)))
		);
		await expect(browser.consent(consent)).resolves.toMatchObject({
			data: {
				clientName: metadataUrl ? 'Kitchen agent' : 'Terminal agent',
				publisher: metadataUrl ? 'agent.example' : null,
				destination: metadataUrl
					? { kind: 'website', host: 'agent.example' }
					: { kind: 'computer', host: '127.0.0.1:41234' },
				email: 'alice@example.test',
				access: ['read', 'full'],
				households: [
					{ id: SECOND_HOUSEHOLD, name: 'Cabin' },
					{ id: MCP_TEST_HOUSEHOLD, name: 'Family' }
				]
			}
		});
		const back = redirectOf(
			await browser.submit(consent, 'connect', [
				['access', 'read'],
				['household', MCP_TEST_HOUSEHOLD]
			])
		);
		expect(`${back.origin}${back.pathname}`).toBe(redirect);
		expect(back.searchParams.get('state')).toBe('sdk-state');

		await first.finishAuth(back.searchParams);
		const client = new Client({ name: 'agent', version: '1' });
		await client.connect(transport());
		await expect(client.callTool({ name: 'list_user_households', arguments: {} })).resolves.toEqual(
			expect.objectContaining({
				content: [expect.objectContaining({ text: expect.stringContaining(MCP_TEST_HOUSEHOLD) })]
			})
		);
		const listed = JSON.stringify(
			await client.callTool({ name: 'list_user_households', arguments: {} })
		);
		expect(listed).not.toContain(SECOND_HOUSEHOLD);
		const write = await client.callTool({
			name: 'create_household_meal',
			arguments: { customMeal: { title: 'Soup' }, date: '2026-08-24' }
		});
		expect(write.isError).toBe(true);
		expect(JSON.stringify(write)).toContain('insufficient_scope');
		await client.close();
	});

	test('a client of the first MCP version needs no metadata and may keep a secret', async () => {
		const registered = (await (
			await maal(
				new Request(`${ORIGIN}/register`, {
					method: 'POST',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify({
						client_name: 'Old\u202e agent',
						redirect_uris: ['cursor://agent/callback']
					})
				})
			)
		).json()) as { client_id: string; client_secret: string; client_name: string };
		expect(registered.client_name).toBe('Old agent');

		const back = await connect(
			authorizeUrl({
				client_id: registered.client_id,
				redirect_uri: 'cursor://agent/callback',
				resource: null
			}),
			{ access: 'full' }
		);
		expect(back.href.startsWith('cursor://agent/callback?')).toBe(true);
		const form = {
			grant_type: 'authorization_code',
			code: back.searchParams.get('code')!,
			code_verifier: VERIFIER
		};
		const basic = (secret: string) => ({
			authorization: `Basic ${btoa(`${registered.client_id}:${secret}`)}`
		});
		expect((await post('/token', form, basic('mcps_wrong'))).status).toBe(401);
		expect((await post('/token', { ...form, client_id: registered.client_id })).status).toBe(401);
		const response = await post('/token', form, basic(registered.client_secret));
		const tokens = (await response.json()) as Tokens;
		expect(response.headers.get('cache-control')).toBe('no-store');
		expect(tokens).toMatchObject({ expires_in: 3600, scope: MAAL_API_SCOPES.join(' ') });
		expect((await useMcp(tokens.access_token)).status).toBe(200);
	});

	test.each(['header', 'form'])(
		'a client someone created signs in with its secret in the %s, until they delete it',
		async (place) => {
			const { client, secret } = await createOwnClient();
			expect(await databaseText()).not.toContain(secret);
			const trade = async (clientSecret: string) => {
				const back = await connect(authorizeUrl({ client_id: client.id }));
				const form = {
					grant_type: 'authorization_code',
					code: back.searchParams.get('code')!,
					redirect_uri: CALLBACK,
					code_verifier: VERIFIER
				};
				return place === 'header'
					? post('/token', form, {
							authorization: `Basic ${btoa(`${client.id}:${clientSecret}`)}`
						})
					: post('/token', { ...form, client_id: client.id, client_secret: clientSecret });
			};
			expect((await trade('mcps_wrong')).status).toBe(401);
			const tokens = (await (await trade(secret)).json()) as Tokens;
			expect((await useMcp(tokens.access_token)).status).toBe(200);
			await expect((await manageClients('GET')).json()).resolves.toEqual({
				clients: [
					{ id: client.id, name: 'My agent', redirectUris: [CALLBACK], lastUsedAt: MCP_TEST_NOW }
				]
			});

			expect((await manageClients('DELETE', { clientId: client.id })).status).toBe(200);
			expect((await useMcp(tokens.access_token)).status).toBe(401);
			expect(
				(await refresh(tokens.refresh_token, { client_id: client.id, client_secret: secret }))
					.status
			).toBe(401);
			await expect(
				openBrowser().open(authorizeUrl({ client_id: client.id }))
			).resolves.toMatchObject({ kind: 'refused', status: 400 });
		}
	);

	test('another person’s client looks like one that does not exist, and keeps working', async () => {
		const { client, secret } = await createOwnClient();
		const back = await connect(authorizeUrl({ client_id: client.id }));
		const tokens = (await (
			await tradeCode(back.searchParams.get('code')!, {
				client_id: client.id,
				client_secret: secret
			})
		).json()) as Tokens;

		await expect((await manageClients('GET', undefined, 'user_bob')).json()).resolves.toEqual({
			clients: []
		});
		const [theirs, unknown] = await Promise.all(
			[client.id, 'mcpc_unknown'].map((clientId) =>
				manageClients('DELETE', { clientId }, 'user_bob')
			)
		);
		expect([theirs!.status, await theirs!.text()]).toEqual([404, await unknown!.text()]);
		expect((await useMcp(tokens.access_token)).status).toBe(200);
	});

	test('a pasted key still works, also as a client credential', async () => {
		const { key } = await new McpKeyRepository(database).create({
			ownerUserId: MCP_TEST_USER,
			label: 'Script',
			preset: 'full_access',
			grantMode: 'all',
			scopes: MAAL_API_SCOPES
		});
		expect((await useMcp(key)).status).toBe(200);
		const grant = { grant_type: 'client_credentials', client_id: 'maal-mcp-key' };
		const answer = (await (
			await post('/token', { ...grant, client_secret: key })
		).json()) as Tokens;
		expect((await useMcp(answer.access_token)).status).toBe(200);
		expect((await post('/token', { ...grant, client_secret: 'mk_wrong' })).status).toBe(401);
	});
});

describe('the connect page', () => {
	test.each<[string, Record<string, string | null>]>([
		['an address the client never registered', { redirect_uri: 'https://evil.example/callback' }],
		['a longer version of a registered address', { redirect_uri: `${CALLBACK}/../steal` }],
		['a registered address with a query added', { redirect_uri: `${CALLBACK}?next=evil` }],
		['no PKCE challenge', { code_challenge: null }],
		['the plain PKCE method', { code_challenge_method: 'plain' }],
		['no PKCE method', { code_challenge_method: null }],
		['a token for another service', { resource: 'https://other.example/mcp' }],
		['a token for another path on Maal', { resource: `${ORIGIN}/api` }],
		['the implicit flow', { response_type: 'token' }],
		['an unknown client', { client_id: 'mcpc_unknown' }]
	])('refuses %s without sending the person anywhere', async (_name, overrides) => {
		const browser = openBrowser();
		await expect(browser.open(authorizeUrl(overrides))).resolves.toMatchObject({
			kind: 'refused',
			status: 400
		});
		expect(browser.jar.size).toBe(0);
	});

	test('refuses a repeated parameter', async () => {
		const url = authorizeUrl();
		url.searchParams.append('redirect_uri', 'https://evil.example/callback');
		await expect(openBrowser().open(url)).resolves.toMatchObject({ kind: 'refused', status: 400 });
	});

	test.each([
		'http://agent.example/client.json',
		'https://localhost/client.json',
		'https://127.0.0.1/client.json',
		'https://2130706433/client.json',
		'https://10.0.0.8/client.json',
		'https://169.254.169.254/latest/meta-data',
		'https://[::1]/client.json',
		'https://[::ffff:10.0.0.8]/client.json',
		'https://[fd00::1]/client.json',
		'https://printer.local/client.json',
		'https://intranet/client.json',
		'https://agent.example:8443/client.json',
		'https://user@agent.example/client.json',
		'https://agent.example/',
		'https://maal.test/client.json'
	])('never reads a client description from %s', async (clientId) => {
		await expect(openBrowser().open(authorizeUrl({ client_id: clientId }))).resolves.toMatchObject({
			kind: 'refused',
			status: 400
		});
		expect(documentRequests).toEqual([]);
	});

	test.each<[string, () => Response]>([
		[
			'redirects to a private address',
			() => new Response(null, { status: 302, headers: { location: 'http://169.254.169.254/' } })
		],
		[
			'names another client',
			() =>
				Response.json({
					client_id: 'https://claude.ai/oauth/client',
					client_name: 'Claude',
					redirect_uris: [CALLBACK]
				})
		],
		['is too large', () => new Response('x'.repeat(20_000))],
		['is not JSON', () => new Response('<html>')]
	])('refuses a client description that %s', async (_name, document) => {
		documents.set(CLIENT_DOCUMENT_URL, document);
		await expect(openBrowser().open(authorizeUrl())).resolves.toMatchObject({ kind: 'refused' });
		expect(documentRequests).toEqual([CLIENT_DOCUMENT_URL]);
	});

	test('answers only the browser that asked, after a sign-in, for ten minutes', async () => {
		const browser = openBrowser();
		const signIn = redirectOf(await browser.open(authorizeUrl()));
		const requestId = [...browser.jar.keys()]
			.find((name) => name.includes('connect_request'))!
			.split('_')
			.at(-1)!;
		const page = new URL(`/authorize/${requestId}`, ORIGIN);
		const expired = { kind: 'refused', status: 400 };
		await expect(browser.consent(page)).resolves.toMatchObject(expired);

		const consent = redirectOf(await browser.signIn(signIn));
		expect(consent.pathname).toBe(page.pathname);
		await expect(openBrowser().consent(consent)).resolves.toMatchObject(expired);
		await expect(openBrowser().submit(consent, 'connect')).resolves.toMatchObject(expired);
		expect((await browser.consent(consent)).kind).toBe('page');
		// Signing in for an agent adds no profile and no session to this browser.
		expect([...browser.jar.keys()].filter((name) => !name.includes('connect'))).toEqual([]);

		advance(10 * 60_000);
		await expect(browser.consent(consent)).resolves.toMatchObject(expired);
	});

	test('gives only what the person may share, and tells the client when they cancel', async () => {
		const browser = openBrowser();
		const consent = redirectOf(
			await browser.signIn(redirectOf(await browser.open(authorizeUrl())))
		);
		for (const fields of [
			[['access', 'read']],
			[['household', MCP_TEST_HOUSEHOLD]],
			[
				['access', 'read'],
				['household', 'org_neighbours']
			]
		] as [string, string][][]) {
			await expect(browser.submit(consent, 'connect', fields)).resolves.toMatchObject({
				kind: 'form-problem'
			});
		}
		const back = redirectOf(await browser.submit(consent, 'cancel'));
		expect(Object.fromEntries(back.searchParams)).toEqual({
			error: 'access_denied',
			state: 'client-state',
			iss: ORIGIN
		});
		expect(JSON.parse(await databaseText())).toEqual([[], [], []]);
	});

	test.each<[string, string | null, string[]]>([
		['no scopes', null, ['read', 'full']],
		['every scope', MAAL_API_SCOPES.join(' '), ['read', 'full']],
		['both food profile scopes', 'food_profile:read food_profile:write', ['read', 'full']],
		['one scope that reads', 'recipes:read', ['read']],
		['only scopes Maal does not know', 'openid profile', ['read']]
	])('offers read-only first to a client that asks for %s', async (_name, scope, access) => {
		const browser = openBrowser();
		const consent = redirectOf(
			await browser.signIn(redirectOf(await browser.open(authorizeUrl({ scope }))))
		);
		await expect(browser.consent(consent)).resolves.toMatchObject({ data: { access } });
		const full = await browser.submit(consent, 'connect', [
			['access', 'full'],
			['household', MCP_TEST_HOUSEHOLD]
		]);
		expect(full.kind).toBe(access.includes('full') ? 'redirect' : 'form-problem');
	});

	test('read-only gives every scope that reads, and tells the client so', async () => {
		const back = await connect(authorizeUrl({ scope: 'recipes:read' }));
		const tokens = (await (await tradeCode(back.searchParams.get('code')!)).json()) as Tokens;
		expect(tokens.scope).toBe(
			'households:read recipes:read meals:read check_ins:read food_profile:read'
		);
	});

	test.each<['connect' | 'cancel', 'connect' | 'cancel']>([
		['connect', 'connect'],
		['connect', 'cancel'],
		['cancel', 'connect']
	])('takes one answer: %s, then %s', async (firstAnswer, secondAnswer) => {
		const fields: [string, string][] = [
			['access', 'read'],
			['household', MCP_TEST_HOUSEHOLD]
		];
		const browser = openBrowser();
		const consent = redirectOf(
			await browser.signIn(redirectOf(await browser.open(authorizeUrl())))
		);
		// A second submit that left before the first answer arrived still carries the cookies.
		const cookies = [...browser.jar];
		redirectOf(await browser.submit(consent, firstAnswer, fields));
		for (const [name, value] of cookies) browser.jar.set(name, value);
		await expect(browser.submit(consent, secondAnswer, fields)).resolves.toMatchObject({
			kind: 'refused',
			status: 409,
			message: expect.stringContaining('connect again')
		});
		const [connections, , codes] = JSON.parse(await databaseText()) as unknown[][];
		const expected = firstAnswer === 'connect' ? 1 : 0;
		expect([connections!.length, codes!.length]).toEqual([expected, expected]);
	});

	test('two submits at the same moment make one connection', async () => {
		const browser = openBrowser();
		const consent = redirectOf(
			await browser.signIn(redirectOf(await browser.open(authorizeUrl())))
		);
		const submit = () =>
			browser.submit(consent, 'connect', [
				['access', 'read'],
				['household', MCP_TEST_HOUSEHOLD]
			]);
		const outcomes = await Promise.all([submit(), submit()]);
		expect(outcomes.map(({ kind }) => kind).sort()).toEqual(['redirect', 'refused']);
		expect(await new McpKeyRepository(database).list(MCP_TEST_USER)).toHaveLength(1);
	});

	test('explains what to do without a plan, or while the account is being deleted', async () => {
		await database.prepare("UPDATE billing_subscriptions SET status = 'canceled'").run();
		const browser = openBrowser();
		const consent = redirectOf(
			await browser.signIn(redirectOf(await browser.open(authorizeUrl())))
		);
		await expect(browser.consent(consent)).resolves.toMatchObject({ data: { blocked: 'no-plan' } });
		await requestAccountDeletion(database, MCP_TEST_USER, new Date().toISOString());
		await expect(browser.consent(consent)).resolves.toMatchObject({
			data: { blocked: 'account-deletion' }
		});
	});
});

describe('codes and tokens', () => {
	test('a code works once, for its own client, address, and verifier', async () => {
		const code = (await connect(authorizeUrl())).searchParams.get('code')!;
		for (const overrides of [
			{ code_verifier: 'w'.repeat(64) },
			{ client_id: 'https://evil.example/client.json' },
			{ redirect_uri: 'http://127.0.0.1/callback' }
		] as Record<string, string>[]) {
			const refused = await tradeCode(code, overrides);
			expect(refused.status).toBe(400);
			await expect(refused.json()).resolves.toMatchObject({ error: 'invalid_grant' });
		}
		const tokens = (await (await tradeCode(code)).json()) as Tokens;
		expect((await useMcp(tokens.access_token)).status).toBe(200);

		expect((await tradeCode(code)).status).toBe(400);
		expect((await useMcp(tokens.access_token)).status).toBe(401);
		expect((await refresh(tokens.refresh_token)).status).toBe(400);
	});

	test('two uses of one code at the same time leave no access', async () => {
		const code = (await connect(authorizeUrl())).searchParams.get('code')!;
		const answers = await Promise.all([tradeCode(code), tradeCode(code)]);
		expect(answers.filter(({ status }) => status === 200).length).toBeLessThanOrEqual(1);
		for (const answer of answers.filter(({ status }) => status === 200)) {
			const { access_token } = (await answer.json()) as Tokens;
			expect((await useMcp(access_token)).status).toBe(401);
		}
	});

	test('a client gets its tokens even when D1 fails right after storing them', async () => {
		const { client_id: clientId } = (await (
			await maal(
				new Request(`${ORIGIN}/register`, {
					method: 'POST',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify({ redirect_uris: [CALLBACK], token_endpoint_auth_method: 'none' })
				})
			)
		).json()) as { client_id: string };
		const back = await connect(authorizeUrl({ client_id: clientId }));
		let stored = false;
		const failing = {
			prepare: (query: string) => {
				if (stored) throw new Error('D1 is down');
				return database.prepare(query);
			},
			batch: async (statements: D1PreparedStatement[]) => {
				if (stored) throw new Error('D1 is down');
				const results = await database.batch(statements);
				stored = true;
				return results;
			}
		} as unknown as D1Database;
		const answer = await answerOAuthClient(
			new Request(`${ORIGIN}/token`, {
				method: 'POST',
				headers: { 'content-type': 'application/x-www-form-urlencoded' },
				body: new URLSearchParams({
					grant_type: 'authorization_code',
					code: back.searchParams.get('code')!,
					client_id: clientId,
					code_verifier: VERIFIER
				}).toString()
			}),
			{ ...environment(), DB: failing }
		);
		expect(stored).toBe(true);
		expect(answer?.status).toBe(200);
		expect((await useMcp(((await answer!.json()) as Tokens).access_token)).status).toBe(200);
	});

	test('a code expires after ten minutes', async () => {
		const code = (await connect(authorizeUrl())).searchParams.get('code')!;
		advance(10 * 60_000);
		expect((await tradeCode(code)).status).toBe(400);
	});

	test('renewing replaces both tokens, and a late second use ends the connection', async () => {
		const first = await connectForTokens();
		advance(60 * 60_000);
		expect((await useMcp(first.access_token)).status).toBe(401);
		expect(
			(await refresh(first.refresh_token, { client_id: 'https://evil.example/c.json' })).status
		).toBe(400);
		const second = (await (await refresh(first.refresh_token)).json()) as Tokens;
		expect(second.refresh_token).not.toBe(first.refresh_token);

		advance(2 * 60_000);
		expect((await refresh(first.refresh_token)).status).toBe(400);
		expect((await useMcp(second.access_token)).status).toBe(401);
		expect((await refresh(second.refresh_token)).status).toBe(400);
	});

	test('two renewals at once get the same refresh token, and either caller can go on', async () => {
		const first = await connectForTokens();
		const renew = async (token: string) => (await (await refresh(token)).json()) as Tokens;
		const [one, two] = await Promise.all([renew(first.refresh_token), renew(first.refresh_token)]);
		expect(two.refresh_token).toBe(one.refresh_token);
		expect((await useMcp(one.access_token)).status).toBe(200);
		expect((await useMcp(two.access_token)).status).toBe(200);

		// Hours later they renew again, a moment apart: still one line of tokens.
		advance(3 * 60 * 60_000);
		const oneLater = await renew(one.refresh_token);
		advance(30_000);
		const twoLater = await renew(two.refresh_token);
		expect(twoLater.refresh_token).toBe(oneLater.refresh_token);
		expect((await useMcp(twoLater.access_token)).status).toBe(200);

		// Minutes apart, the second caller looks exactly like a thief, so the connection ends.
		advance(3 * 60 * 60_000);
		const last = await renew(oneLater.refresh_token);
		advance(2 * 60_000);
		expect((await refresh(twoLater.refresh_token)).status).toBe(400);
		expect((await useMcp(last.access_token)).status).toBe(401);
	});

	test('a changed server secret fails a retry, and keeps the agent connected', async () => {
		const first = await connectForTokens();
		const second = (await (await refresh(first.refresh_token)).json()) as Tokens;
		cookiePassword = 'q'.repeat(32);
		expect((await refresh(first.refresh_token)).status).toBe(400);
		expect((await useMcp(second.access_token)).status).toBe(200);
		expect((await refresh(second.refresh_token)).status).toBe(200);
	});

	test('work only for the Maal address that issued them', async () => {
		const tokens = await connectForTokens();
		expect((await useMcp(tokens.access_token, 'https://staging.maal.is')).status).toBe(401);
		expect(
			(await refresh(tokens.refresh_token, { resource: 'https://other.example/mcp' })).status
		).toBe(400);
		const foreign = [
			btoa('{"alg":"none"}'),
			btoa(`{"sub":"${MCP_TEST_USER}","aud":"https://other.example/mcp"}`),
			''
		].join('.');
		for (const credential of [foreign, tokens.refresh_token, `mat_${'a'.repeat(43)}`]) {
			expect((await useMcp(credential)).status).toBe(401);
		}
	});

	test('work only as `Authorization: Bearer`, unlike a pasted key', async () => {
		const { access_token } = await connectForTokens();
		for (const header of ['authorization', 'x-api-key']) {
			const refused = await useMcp(access_token, ORIGIN, { [header]: access_token });
			expect(refused.status).toBe(401);
		}
		expect((await useMcp(access_token)).status).toBe(200);
	});

	test('are stored as hashes and never logged', async () => {
		const logged: unknown[] = [];
		for (const method of ['log', 'info', 'warn', 'error', 'debug'] as const) {
			vi.spyOn(console, method).mockImplementation((...values) => void logged.push(values));
		}
		const code = (await connect(authorizeUrl())).searchParams.get('code')!;
		const tokens = (await (await tradeCode(code)).json()) as Tokens;
		await refresh(tokens.refresh_token);
		await tradeCode(code, { code_verifier: 'x' });
		const written = `${await databaseText()}${JSON.stringify(logged)}`;
		for (const secret of [code, tokens.access_token, tokens.refresh_token, VERIFIER]) {
			expect(written).not.toContain(secret);
		}
		vi.restoreAllMocks();
	});
});

describe('ending access', () => {
	const plan = async (status: string) =>
		database.prepare('UPDATE billing_subscriptions SET status = ?').bind(status).run();

	test.each<[string, number, string, () => unknown]>([
		[
			'the person disconnects it',
			401,
			'invalid_mcp_key',
			async () => {
				const keys = new McpKeyRepository(database);
				const [connection] = await keys.list(MCP_TEST_USER);
				expect(connection).toMatchObject({ label: 'Kitchen agent', signedIn: true });
				await keys.revoke(MCP_TEST_USER, connection!.id);
				expect(await keys.list(MCP_TEST_USER)).toEqual([]);
			}
		],
		[
			'the person leaves the household',
			403,
			'/subscribe',
			() => (workos.memberships = [membership(SECOND_HOUSEHOLD)])
		],
		['the plan ends', 403, '/subscribe', () => plan('canceled')],
		[
			'the account is being deleted',
			403,
			'/settings/account',
			() => requestAccountDeletion(database, MCP_TEST_USER, new Date().toISOString())
		]
	])('stops at the next request when %s', async (_name, status, help, end) => {
		const tokens = await connectForTokens({ access: 'full' });
		expect((await useMcp(tokens.access_token)).status).toBe(200);
		await end();
		const refused = await useMcp(tokens.access_token);
		expect(refused.status).toBe(status);
		expect(await refused.text()).toContain(help);
	});

	test('a client can disconnect itself, but not another client', async () => {
		const tokens = await connectForTokens();
		const revoke = (clientId: string) =>
			post('/revoke', { token: tokens.refresh_token, client_id: clientId });
		expect((await revoke('https://evil.example/client.json')).status).toBe(200);
		expect((await useMcp(tokens.access_token)).status).toBe(200);
		expect((await revoke(CLIENT_DOCUMENT_URL)).status).toBe(200);
		expect((await useMcp(tokens.access_token)).status).toBe(401);
	});

	test('a connection cannot be turned into a key', async () => {
		await connectForTokens();
		const keys = new McpKeyRepository(database);
		const [connection] = await keys.list(MCP_TEST_USER);
		await expect(keys.reroll(MCP_TEST_USER, connection!.id)).resolves.toBeNull();
	});

	test('the nightly cleanup keeps used connections and removes ended ones', async () => {
		const tokens = await connectForTokens();
		await purgeEndedMcpSignIns(database, new Date().toISOString());
		expect((await useMcp(tokens.access_token)).status).toBe(200);
		advance(91 * 24 * 60 * 60_000);
		expect((await refresh(tokens.refresh_token)).status).toBe(400);
		await purgeEndedMcpSignIns(database, new Date().toISOString());
		expect(JSON.parse(await databaseText())).toEqual([[], [], []]);
	});

	test('the nightly cleanup keeps a client someone created, used or not', async () => {
		const [used, unused] = [await createOwnClient(), await createOwnClient()];
		const back = await connect(authorizeUrl({ client_id: used.client.id }));
		await tradeCode(back.searchParams.get('code')!, {
			client_id: used.client.id,
			client_secret: used.secret
		});
		advance(365 * 24 * 60 * 60_000);
		await purgeEndedMcpSignIns(database, new Date().toISOString());
		const { clients } = (await (await manageClients('GET')).json()) as {
			clients: { id: string }[];
		};
		expect(clients.map(({ id }) => id).sort()).toEqual([used.client.id, unused.client.id].sort());
	});

	test('the nightly cleanup drops a registration that never connected after a week', async () => {
		const register = async () =>
			(await (
				await maal(
					new Request(`${ORIGIN}/register`, {
						method: 'POST',
						headers: { 'content-type': 'application/json' },
						body: JSON.stringify({ redirect_uris: [CALLBACK], token_endpoint_auth_method: 'none' })
					})
				)
			).json()) as { client_id: string };
		const [used, unused] = [await register(), await register()];
		const back = await connect(authorizeUrl({ client_id: used.client_id }));
		const code = back.searchParams.get('code')!;
		const tokens = (await (await tradeCode(code, { client_id: used.client_id })).json()) as Tokens;
		// Asking for tokens without a connection does not make a registration look used.
		expect((await tradeCode('mcode_x', { client_id: unused.client_id })).status).toBe(400);
		await post('/revoke', { token: tokens.refresh_token, client_id: used.client_id });

		const clientIds = async () => {
			await purgeEndedMcpSignIns(database, new Date().toISOString());
			const [, clients] = JSON.parse(await databaseText()) as { id: string }[][];
			return clients!.map(({ id }) => id).sort();
		};
		advance(6 * 24 * 60 * 60_000);
		expect(await clientIds()).toEqual([used.client_id, unused.client_id].sort());
		advance(24 * 60 * 60_000);
		expect(await clientIds()).toEqual([used.client_id]);
		advance(84 * 24 * 60 * 60_000);
		expect(await clientIds()).toEqual([]);
	});
});

test('stops reading a request that is too long, also without a length', async () => {
	let sent = 0;
	const body = new ReadableStream<Uint8Array>({
		pull(controller) {
			sent += 1;
			if (sent > 1_000) controller.close();
			else controller.enqueue(new Uint8Array(4_096).fill(97));
		}
	});
	const response = await maal(
		new Request(`${ORIGIN}/token`, {
			method: 'POST',
			headers: { 'content-type': 'application/x-www-form-urlencoded' },
			body,
			duplex: 'half'
		} as RequestInit)
	);
	expect(response.status).toBe(400);
	await expect(response.json()).resolves.toMatchObject({ error: 'invalid_request' });
	expect(sent).toBeLessThan(10);
});

/** The addresses each client publishes, and the one it uses, as read on 2026-12-25. */
test.each<[string, string[], string, boolean]>([
	[
		'Claude',
		['https://claude.ai/api/mcp/auth_callback'],
		'https://claude.ai/api/mcp/auth_callback',
		true
	],
	[
		'Claude Code',
		['http://localhost/callback', 'http://127.0.0.1/callback'],
		'http://localhost:3118/callback',
		true
	],
	[
		'ChatGPT',
		['https://chatgpt.com/connector_platform_oauth_redirect'],
		'https://chatgpt.com/connector_platform_oauth_redirect',
		true
	],
	[
		'VS Code',
		['http://127.0.0.1:33418/', 'https://vscode.dev/redirect'],
		'http://127.0.0.1:41000/',
		true
	],
	[
		'Cursor',
		['cursor://anysphere.cursor-mcp/oauth/callback', 'http://localhost:8787/callback'],
		'cursor://anysphere.cursor-mcp/oauth/callback',
		true
	],
	['another path on the computer', ['http://localhost/callback'], 'http://localhost:1/x', false],
	[
		'another name for the computer',
		['http://localhost/callback'],
		'http://127.0.0.1/callback',
		false
	],
	['another port on a website', ['https://a.example/cb'], 'https://a.example:8443/cb', false],
	['a website without encryption', ['http://a.example/cb'], 'http://a.example/cb', false],
	['a script', ['javascript:alert(1)'], 'javascript:alert(1)', false],
	[
		'a host that only starts alike',
		['http://localhost/cb'],
		'http://localhost.evil.example/cb',
		false
	]
])('%s can be sent back only where it registered', (_name, registered, requested, expected) => {
	expect(isRegisteredRedirect(registered, requested)).toBe(expected);
});

test('no other site can show the connect pages in a frame, or keep a copy', async () => {
	const url = new URL('/authorize/x', ORIGIN);
	const response = await handle({
		event: { url, request: new Request(url), route: { id: '/authorize/[request]' } } as never,
		resolve: async () => new Response('page')
	});
	expect(Object.fromEntries(response.headers)).toMatchObject({
		'cache-control': 'no-store',
		'content-security-policy': "frame-ancestors 'none'",
		'x-frame-options': 'DENY',
		'referrer-policy': 'same-origin'
	});
});

test('open endpoints refuse a network that calls too often', async () => {
	allowed = false;
	await expect(openBrowser().open(authorizeUrl())).resolves.toMatchObject({ status: 429 });
	expect((await tradeCode('mcode_x')).status).toBe(429);
	expect(
		(await maal(new Request(`${ORIGIN}/register`, { method: 'POST', body: '{}' }))).status
	).toBe(429);
	expect(documentRequests).toEqual([]);
});
