import { expect, it } from 'vitest';

import { withoutWww } from '$lib/www-redirect.js';

// `src/worker.ts` can't be imported here: it needs a file that only a build writes.
it('sends www visitors to the same page on maal.is and leaves other hosts alone', () => {
	expect(withoutWww('http://www.maal.is/legal/privacy?from=mail&lang=nl')).toBe(
		'https://maal.is/legal/privacy?from=mail&lang=nl'
	);
	expect(withoutWww('https://maal.is/legal/privacy')).toBeNull();
	expect(withoutWww('https://staging.maal.is/plan')).toBeNull();
});
