import * as m from '$lib/paraglide/messages';
import { error } from '@sveltejs/kit';
import { loadDocument, getPolicyVersion } from '$lib/legal/policies';
import type { PageLoad } from './$types';

export const load: PageLoad = ({ params }) => {
	const document = getPolicyVersion(params.policy, params.version);
	if (!document) error(404, m.legal_missing());
	return loadDocument(document);
};
