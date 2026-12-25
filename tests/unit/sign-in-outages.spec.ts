import { afterEach, beforeEach, expect, test, vi } from 'vitest';

import { createAuthSlotId } from '$lib/auth-slots/contracts.js';
import { authSlotAdapterFor, authSlotCookieName } from '$lib/server/auth-slots/index.js';
import { reportError } from '$lib/server/observability/report-error.js';

import { GET as readSlot } from '../../src/routes/api/auth-slots/[slot]/+server.js';
import { POST as refreshSlot } from '../../src/routes/api/auth-slots/[slot]/refresh/+server.js';
import { GET as listMcpKeys } from '../../src/routes/api/auth-slots/[slot]/mcp-keys/+server.js';
import { POST as importRecipe } from '../../src/routes/api/auth-slots/[slot]/recipes/import-url/+server.js';

vi.mock('$lib/server/observability/report-error.js', () => ({ reportError: vi.fn() }));

/** Someone with a valid session, on the real WorkOS library with a replaced network. */
const slot = createAuthSlotId();
const environment = {
	DB: {},
	RECIPE_URL_RATE_LIMIT: { limit: async () => ({ success: true }) },
	WORKOS_API_KEY: 'test-key',
	WORKOS_CLIENT_ID: 'client_test',
	WORKOS_COOKIE_PASSWORD: 'a'.repeat(32)
};
const accessToken = [{ alg: 'RS256' }, { sid: 'session_alice' }, 'signature']
	.map((part) => btoa(JSON.stringify(part)).replaceAll('=', ''))
	.join('.');
const workos = vi.fn<typeof fetch>();
let session: string;

beforeEach(async () => {
	vi.mocked(reportError).mockClear();
	workos.mockReset().mockImplementation(async () =>
		Response.json({
			user: { id: 'user_alice', email: 'alice@example.test' },
			access_token: accessToken,
			refresh_token: 'refresh_alice'
		})
	);
	vi.stubGlobal('fetch', workos);
	({ sealedSession: session } = await authSlotAdapterFor(environment).exchangeCode({
		code: 'code_alice'
	}));
	workos.mockClear();
});

afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

const send = async (
	handle: (event: never) => unknown,
	{ body, env = {} }: { body?: string; env?: Record<string, unknown> } = {}
) => {
	const url = new URL('https://maal.test/');
	const cookies = {
		get: (name: string) => (name === authSlotCookieName(slot) ? session : undefined),
		set: vi.fn(),
		delete: vi.fn()
	};
	const response = (await handle({
		url,
		request: new Request(url, body === undefined ? {} : { method: 'POST', body }),
		params: { slot },
		cookies,
		platform: { env: { ...environment, ...env } }
	} as never)) as Response;
	return { status: response.status, cookies };
};

const recipe = JSON.stringify({ householdId: 'org_home', url: 'https://example.test/soup' });

test.each([
	['reading the slot', readSlot],
	['a refresh', refreshSlot]
])('%s keeps a valid cookie when opening it fails on our side', async (_name, handle) => {
	vi.spyOn(crypto.subtle, 'deriveKey').mockRejectedValue(
		new DOMException('The operation failed.', 'OperationError')
	);
	const { status, cookies } = await send(handle);
	expect(status).toBe(503);
	expect(reportError).toHaveBeenCalledOnce();
	expect(cookies.delete).not.toHaveBeenCalled();
	expect(cookies.set).not.toHaveBeenCalled();
});

test.each(['null', '{', '[]', '"x"', '{"organizationId":5}'])(
	'a refresh with the body %s renews nothing',
	async (body) => {
		const { status, cookies } = await send(refreshSlot, { body });
		expect(status).toBe(400);
		expect(workos).not.toHaveBeenCalled();
		expect(cookies.set).not.toHaveBeenCalled();
		expect(cookies.delete).not.toHaveBeenCalled();
		expect(reportError).not.toHaveBeenCalled();
	}
);

test.each([undefined, '{}'])('a refresh with the body %s renews the session', async (body) => {
	const { status, cookies } = await send(refreshSlot, { body });
	expect(status).toBe(200);
	expect(cookies.set).toHaveBeenCalledOnce();
});

test('a recipe import without the WorkOS key is our own error', async () => {
	const { status } = await send(importRecipe, { body: recipe, env: { WORKOS_API_KEY: '' } });
	expect(status).toBe(503);
	expect(reportError).toHaveBeenCalledOnce();
});

test.each<[string, (event: never) => unknown, string | undefined]>([
	['MCP keys', listMcpKeys, undefined],
	['a recipe import', importRecipe, recipe]
])('%s: an unreachable WorkOS is no bad request', async (_name, handle, body) => {
	workos.mockRejectedValue(new TypeError('Network connection lost.'));
	const { status, cookies } = await send(handle, { body });
	expect(status).toBe(503);
	expect(reportError).toHaveBeenCalledOnce();
	expect(cookies.delete).not.toHaveBeenCalled();
});
