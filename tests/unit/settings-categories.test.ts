import { expect, test } from 'vitest';

import { settingsCategoryFromParam } from '$lib/settings/categories.js';

test('an address for settings that are not there yet opens the account', () => {
	expect(settingsCategoryFromParam('billing')).toBe('billing');
	expect(settingsCategoryFromParam('notifications')).toBe('account');
	expect(settingsCategoryFromParam('unknown')).toBe('account');
});
