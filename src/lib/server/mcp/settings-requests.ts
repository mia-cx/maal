import { isHttpError } from '@sveltejs/kit';
import { Either, Schema } from 'effect';

import { reportError } from '$lib/server/observability/report-error.js';

import { McpKeyRequestError } from './keys.js';

/** What the routes behind the MCP settings answer with: nobody may keep a copy of a secret. */
export const noStore = { 'cache-control': 'no-store' };

/** Reads what the settings sent to a key or client route. */
export const readSettingsRequest = async <A, I>(
	request: Request,
	schema: Schema.Schema<A, I>
): Promise<A> => {
	if (Number(request.headers.get('content-length') ?? 0) > 32_768) {
		throw new McpKeyRequestError('request_too_large');
	}
	const decoded = Schema.decodeUnknownEither(schema)(await request.json().catch(() => null));
	if (Either.isLeft(decoded)) throw new McpKeyRequestError('invalid_request');
	return decoded.right;
};

/** Turns a refusal of a key or client route into a code that `mcp-key-errors.ts` can explain. */
export const settingsErrorResponse = (cause: unknown): Response => {
	// SvelteKit answers its own errors, such as the 404 for a malformed slot ID.
	if (isHttpError(cause)) throw cause;
	// Only our own errors have a tag. The code of another one, such as WorkOS's, says nothing here.
	const refusal = cause && typeof cause === 'object' && '_tag' in cause ? cause : null;
	const tag = refusal?._tag ?? null;
	const code = refusal && 'code' in refusal ? refusal.code : tag;
	const status =
		tag === 'SyncUnauthenticated'
			? 401
			: code === 'household_forbidden' || code === 'no_remote_service'
				? 403
				: tag === 'McpKeyLimitError' || code === 'client_limit'
					? 429
					: code === 'not_found'
						? 404
						: tag === 'McpKeyRequestError'
							? 400
							: 503;
	if (status >= 500) reportError(cause);
	return Response.json(
		{ error: status === 503 ? 'mcp_key_storage_unavailable' : code },
		{ status, headers: noStore }
	);
};
