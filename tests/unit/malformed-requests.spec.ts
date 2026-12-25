import { isHttpError } from '@sveltejs/kit';
import { beforeEach, expect, test, vi } from 'vitest';

import { createAuthSlotId } from '$lib/auth-slots/contracts.js';
import {
	AUTH_FLOW_LIFETIME_MS,
	AUTH_FLOW_MARKER_VALUE,
	authFlowCookieName,
	authSlotCookieName,
	sealAuthFlow
} from '$lib/server/auth-slots/index.js';
import { reportError } from '$lib/server/observability/report-error.js';

import { GET as finishSignIn } from '../../src/routes/api/auth/callback/+server.js';
import { POST as refreshSlot } from '../../src/routes/api/auth-slots/[slot]/refresh/+server.js';
import { POST as signOut } from '../../src/routes/api/auth-slots/[slot]/sign-out/+server.js';
import { POST as deleteAccount } from '../../src/routes/api/auth-slots/[slot]/account-deletion/+server.js';
import { GET as billingStatus } from '../../src/routes/api/auth-slots/[slot]/billing/status/+server.js';
import { POST as joinHousehold } from '../../src/routes/api/auth-slots/[slot]/households/join/+server.js';
import {
	GET as listMcpKeys,
	POST as createMcpKey
} from '../../src/routes/api/auth-slots/[slot]/mcp-keys/+server.js';
import { GET as readPicture } from '../../src/routes/api/auth-slots/[slot]/pictures/[pictureId]/+server.js';
import { POST as importRecipe } from '../../src/routes/api/auth-slots/[slot]/recipes/import-url/+server.js';
import { POST as pullSync } from '../../src/routes/api/auth-slots/[slot]/sync/pull/+server.js';

vi.mock('$lib/server/observability/report-error.js', () => ({ reportError: vi.fn() }));

const slot = createAuthSlotId();
const nonce = createAuthSlotId();
const secret = 'a'.repeat(32);
const now = Date.now();
/** A sign-in that anyone can start. */
const state = await sealAuthFlow(
	{
		schemaVersion: 1,
		authSlotId: slot,
		purpose: 'add-profile',
		expectedUserId: null,
		returnTo: '/plan',
		nonce,
		issuedAt: new Date(now).toISOString(),
		expiresAt: new Date(now + AUTH_FLOW_LIFETIME_MS).toISOString()
	},
	secret
);

const recipe = JSON.stringify({ householdId: 'org_home', url: 'https://example.test/soup' });
const badSlot = { slot: 'abc' };
/** WorkOS's library throws on this one, instead of calling it invalid. */
const badCookie = { cookie: 'Fe26.2*1*a*b*c**d*%' };
/** As long as a real signature. */
const mac = 'x'.repeat(43);

beforeEach(() => {
	vi.mocked(reportError).mockClear();
	vi.stubGlobal('fetch', async () =>
		Response.json({ error: 'invalid_grant', error_description: 'Invalid code.' }, { status: 400 })
	);
});

interface Sent {
	readonly slot?: string;
	readonly cookie?: string;
	readonly query?: string;
	readonly body?: string;
}

/** Anyone can send these without signing in, so none may count as an outage or use up the reports. */
test.each<[string, (event: never) => unknown, Sent, number]>([
	['auth slot, malformed slot', refreshSlot, badSlot, 404],
	['account deletion, malformed slot', deleteAccount, badSlot, 404],
	['billing, malformed slot', billingStatus, badSlot, 404],
	['household administration, malformed slot', joinHousehold, badSlot, 404],
	['MCP keys, malformed slot', listMcpKeys, badSlot, 404],
	['pictures, malformed slot', readPicture, badSlot, 404],
	['sync, malformed slot', pullSync, badSlot, 404],
	['recipe import, malformed slot', importRecipe, { ...badSlot, body: recipe }, 404],
	['auth slot, unreadable cookie', refreshSlot, badCookie, 401],
	[
		'auth slot, cookie with a bad expiry',
		refreshSlot,
		{ cookie: `Fe26.2*1*a*b*c*x*d*${mac}` },
		401
	],
	[
		'auth slot, cookie with a bad password number',
		refreshSlot,
		{ cookie: `Fe26.2*constructor*a*b*c**d*${mac}` },
		401
	],
	['sign-out, unreadable cookie', signOut, badCookie, 204],
	['account deletion, unreadable cookie', deleteAccount, badCookie, 401],
	['billing, unreadable cookie', billingStatus, badCookie, 401],
	['household administration, unreadable cookie', joinHousehold, badCookie, 401],
	['MCP keys, unreadable cookie', listMcpKeys, badCookie, 401],
	['pictures, unreadable cookie', readPicture, badCookie, 401],
	['sync, unreadable cookie', pullSync, badCookie, 401],
	['recipe import, unreadable cookie', importRecipe, { ...badCookie, body: recipe }, 401],
	['billing status without a household', billingStatus, { query: '' }, 400],
	['MCP keys, unreadable body', createMcpKey, { ...badCookie, body: '{' }, 400],
	['auth slot, a body of null', refreshSlot, { ...badCookie, body: 'null' }, 400],
	['recipe import, unreadable body', importRecipe, { ...badCookie, body: '{' }, 400],
	['recipe import, incomplete body', importRecipe, { ...badCookie, body: '{}' }, 400],
	['sign-in with a made-up code', finishSignIn, { query: `?state=${state}&code=made-up` }, 400]
])('%s', async (_name, handle, sent, status) => {
	const url = new URL(`https://maal.test/${sent.query ?? '?householdId=org_home'}`);
	const cookies: Record<string, string | undefined> = {
		[authSlotCookieName(slot)]: sent.cookie,
		[authFlowCookieName(nonce)]: AUTH_FLOW_MARKER_VALUE
	};
	const event = {
		url,
		request: new Request(url, sent.body ? { method: 'POST', body: sent.body } : {}),
		params: { slot: sent.slot ?? slot },
		cookies: { get: (name: string) => cookies[name], set: vi.fn(), delete: vi.fn() },
		getClientAddress: () => '203.0.113.1',
		platform: {
			env: {
				DB: {},
				UGC: {},
				RECIPE_URL_RATE_LIMIT: {},
				WORKOS_API_KEY: 'test-key',
				WORKOS_CLIENT_ID: 'client_test',
				WORKOS_COOKIE_PASSWORD: secret
			}
		}
	};
	const outcome = await Promise.resolve(handle(event as never)).catch((thrown: unknown) => thrown);
	const answer = isHttpError(outcome) || outcome instanceof Response ? outcome.status : outcome;
	expect(answer).toBe(status);
	expect(reportError).not.toHaveBeenCalled();
});
