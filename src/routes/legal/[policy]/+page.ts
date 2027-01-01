import * as m from '$lib/paraglide/messages';
import { error } from '@sveltejs/kit';
import { loadDocument, getPolicy } from '$lib/legal/policies';
import type { PageLoad } from './$types';

export const load: PageLoad = ({ params }) => {
	const policy = getPolicy(params.policy);
	if (!policy) error(404, m.legal_missing());

	return loadDocument(policy.current);
};
