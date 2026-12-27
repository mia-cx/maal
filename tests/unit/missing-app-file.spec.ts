import { expect, test } from 'vitest';

import { forgetMissingAppFile } from '$lib/server/missing-app-file.js';

const year = 'public, immutable, max-age=31536000';

test.each([
	['/_app/immutable/entry/app.js', 404, 'no-store'],
	['/_app/immutable/entry/app.js', 200, year],
	['/recipes', 404, year]
])('%s with status %i is kept as "%s"', (path, status, expected) => {
	const response = new Response('', { status, headers: { 'cache-control': year } });

	const answer = forgetMissingAppFile(new Request(`https://maal.test${path}`), response);

	expect(answer.status).toBe(status);
	expect(answer.headers.get('cache-control')).toBe(expected);
});
