import { expect, it, vi } from 'vitest';

import worker from '../../src/worker.js';

// The build writes this module, and unit tests run without a build.
vi.mock('../../.svelte-kit/cloudflare/_worker.js', () => ({
	default: { fetch: () => new Response('the app') }
}));

const visit = (url: string) =>
	worker.fetch(new Request(url) as never, {} as Env, {} as ExecutionContext);

it('sends www visitors to the same page on maal.is and leaves maal.is alone', async () => {
	const redirected = await visit('http://www.maal.is/legal/privacy?from=mail&lang=nl');
	expect(redirected.status).toBe(301);
	expect(redirected.headers.get('location')).toBe(
		'https://maal.is/legal/privacy?from=mail&lang=nl'
	);

	expect(await (await visit('https://maal.is/legal/privacy')).text()).toBe('the app');
});
