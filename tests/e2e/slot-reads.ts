import type { Page, Request } from '@playwright/test';

/** The one background read of a signed-in profile's slot each time it opens (spec §8.3). */
export const isSlotRead = (request: Request): boolean =>
	request.method() === 'GET' &&
	/^\/api\/auth-slots\/[a-z0-9]{32}\/$/.test(new URL(request.url()).pathname);

/** Seeded slots have no server session; an unreachable Worker leaves the fixture signed in. */
export const holdSlotReads = (page: Page): Promise<unknown> =>
	page.route('**/api/auth-slots/*/', (route) =>
		isSlotRead(route.request()) ? route.fulfill({ status: 503 }) : route.fallback()
	);
