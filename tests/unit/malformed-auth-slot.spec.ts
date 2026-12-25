import { isHttpError } from '@sveltejs/kit';
import { beforeEach, expect, test, vi } from 'vitest';

import { reportError } from '$lib/server/observability/report-error.js';

import { POST as refreshSlot } from '../../src/routes/api/auth-slots/[slot]/refresh/+server.js';
import { POST as deleteAccount } from '../../src/routes/api/auth-slots/[slot]/account-deletion/+server.js';
import { GET as billingStatus } from '../../src/routes/api/auth-slots/[slot]/billing/status/+server.js';
import { POST as joinHousehold } from '../../src/routes/api/auth-slots/[slot]/households/join/+server.js';
import { GET as listMcpKeys } from '../../src/routes/api/auth-slots/[slot]/mcp-keys/+server.js';
import { GET as readPicture } from '../../src/routes/api/auth-slots/[slot]/pictures/[pictureId]/+server.js';
import { POST as pullSync } from '../../src/routes/api/auth-slots/[slot]/sync/pull/+server.js';

vi.mock('$lib/server/observability/report-error.js', () => ({ reportError: vi.fn() }));

beforeEach(() => vi.mocked(reportError).mockClear());

/** One route for each error handler that reports to Sentry. Anyone can send these requests. */
test.each<[string, (event: never) => unknown]>([
	['auth slots', refreshSlot],
	['account deletion', deleteAccount],
	['billing', billingStatus],
	['household administration', joinHousehold],
	['MCP keys', listMcpKeys],
	['pictures', readPicture],
	['sync', pullSync]
])('%s: a malformed slot in the address is a 404 that is not reported', async (_name, handle) => {
	const url = new URL('https://maal.test/api/auth-slots/abc?householdId=org_home');
	const event = {
		url,
		request: new Request(url),
		params: { slot: 'abc' },
		platform: { env: { DB: {}, UGC: {} } }
	};
	const outcome = await Promise.resolve(handle(event as never)).catch((thrown: unknown) => thrown);
	expect(isHttpError(outcome) ? outcome.status : outcome).toBe(404);
	expect(reportError).not.toHaveBeenCalled();
});
