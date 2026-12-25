import { describe, expect, test } from 'vitest';

import { workosPlanGrant } from '$lib/domain/billing/grants.js';

describe('WorkOS metadata grants', () => {
	test.each([
		['an organization grant token', {}, { maal_grant: 'beta' }, 'org_a', 'household'],
		['an organization lifetime key', {}, { lifetime_grant: 'yes' }, 'org_a', 'household'],
		['a user grant anywhere', { maal_entitlement: 'maal:employee' }, {}, 'org_b', 'personal'],
		[
			'a scoped user grant in its household',
			{ maal_grant: 'beta household:org_a' },
			{},
			'org_a',
			'personal'
		],
		['both kinds at once', { maal_grant: 'beta' }, { maal_grant: 'beta' }, 'org_a', 'household'],
		[
			'a scoped user grant elsewhere',
			{ maal_grant: 'beta household:org_a' },
			{},
			'org_b',
			undefined
		],
		['a bare household scope', { maal_grants: 'maal:household:org_a' }, {}, 'org_a', 'personal'],
		['a list split by commas', { maal_grants: 'reward, household:org_b' }, {}, 'org_b', 'personal'],
		['an unknown token', { maal_grant: 'gold' }, { maal_grant: 'gold' }, 'org_a', undefined],
		['metadata under another key', { plan: 'lifetime' }, { tier: 'free' }, 'org_a', undefined],
		['no metadata', {}, {}, 'org_a', undefined]
	])('%s', (_, userMetadata, organizationMetadata, householdId, expected) => {
		expect(workosPlanGrant({ householdId, userMetadata, organizationMetadata })).toBe(expected);
	});
});
