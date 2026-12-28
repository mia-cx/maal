import { redirect } from '@sveltejs/kit';

import {
	isSettingsCategory,
	settingsRedirectPath,
	settingsRouteCategories
} from '$lib/settings/routes.js';
import type { EntryGenerator, PageLoad } from './$types';

export const entries: EntryGenerator = () =>
	[...settingsRouteCategories, 'billing'].map((category) => ({ category }));

export const load: PageLoad = ({ params }) => {
	// The household's own screen has the plan now.
	if (params.category === 'billing') redirect(307, '/household#plan');
	throw redirect(
		307,
		settingsRedirectPath(isSettingsCategory(params.category) ? params.category : undefined)
	);
};
