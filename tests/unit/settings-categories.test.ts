import { expect, test } from 'vitest';

import { settingsCategoryFromParam } from '$lib/settings/categories.js';

test('an address for settings that are not there yet opens the account', () => {
	expect(settingsCategoryFromParam('notifications')).toBe('account');
	expect(settingsCategoryFromParam('unknown')).toBe('account');
});

test('the old address for billing opens no settings, because the household has the plan', () => {
	expect(settingsCategoryFromParam('billing')).toBeNull();
});
