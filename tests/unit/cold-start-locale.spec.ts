import type { Handle } from '@sveltejs/kit/hooks';
import { expect, test, vi } from 'vitest';

vi.mock('$app/state', () => ({ page: { status: 500 } }));

test('the first requests of a Worker, almost at once, each get their own language', async () => {
	// A Worker that has not answered anything yet.
	vi.resetModules();
	const { handle } = await import('../../src/hooks.server.js');
	const { getLocale, locales } = await import('$lib/paraglide/runtime.js');
	const m = await import('$lib/paraglide/messages.js');
	const { render } = await import('svelte/server');
	const { default: ErrorPlace } = await import('$lib/components/error-place.svelte');

	/** Answers with the language of the page, and with the error page, which has to work as well. */
	const open = async (path: string): Promise<string> => {
		const url = new URL(path, 'https://maal.test');
		const event = { url, request: new Request(url), route: { id: '/(public)' } };
		const resolve = async () => {
			// The other requests come in while this page still loads its data.
			await new Promise((loaded) => setTimeout(loaded, 20));
			return new Response(getLocale() + render(ErrorPlace).body);
		};
		return (await handle({ event, resolve } as unknown as Parameters<Handle>[0])).text();
	};

	const answers: Promise<string>[] = [];
	for (const locale of locales) {
		answers.push(open(`/${locale}`));
		// In the same instant they would all wait for the same thing, and nothing could go wrong.
		await Promise.resolve();
	}
	await expect(Promise.all(answers)).resolves.toEqual(
		locales.map((locale) =>
			expect.stringMatching(new RegExp(`^${locale}<.*${m.menu_try_again({}, { locale })}`, 's'))
		)
	);
});
