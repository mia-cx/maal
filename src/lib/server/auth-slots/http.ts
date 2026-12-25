import { isHttpError, json } from '@sveltejs/kit';

import { reportError } from '$lib/server/observability/report-error.js';

export function taggedErrorResponse(error: unknown) {
	// SvelteKit answers its own errors, such as the 404 for a malformed slot ID.
	if (isHttpError(error)) throw error;
	const tag =
		typeof error === 'object' && error !== null && '_tag' in error && typeof error._tag === 'string'
			? error._tag
			: 'AuthSlotUnavailable';
	const status =
		tag === 'AuthSlotIdentityMismatch'
			? 403
			: tag === 'AuthSlotAlreadyBound'
				? 409
				: tag === 'AuthSlotBindingMissing'
					? 401
					: tag === 'AuthSlotCookieTooLarge'
						? 502
						: tag === 'AuthSlotConfigurationError' || tag === 'AuthSlotUnavailable'
							? 503
							: 400;
	if (status >= 500) reportError(error);
	return json({ error: { _tag: tag } }, { status });
}
