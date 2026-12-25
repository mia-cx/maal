import { isHttpError } from '@sveltejs/kit';
import { Either, Schema } from 'effect';
import type { RequestHandler } from './$types';

import {
	MAAL_API_SCOPES,
	MCP_KEY_PRESETS,
	McpKeyRepository,
	McpKeyRequestError,
	assertMcpKeyManagementCapability,
	canonicalMcpKeyExpiry,
	type MaalApiScope,
	type McpKeyPreset
} from '$lib/server/mcp/index.js';
import { reportError } from '$lib/server/observability/report-error.js';
import { authenticateSyncSlot } from '$lib/server/sync/auth.js';

const CreateKeySchema = Schema.Struct({
	label: Schema.String.pipe(Schema.minLength(2), Schema.maxLength(80)),
	preset: Schema.optional(Schema.Literal(...MCP_KEY_PRESETS)),
	grantMode: Schema.Literal('all', 'selected'),
	scopes: Schema.Array(Schema.Literal(...MAAL_API_SCOPES)).pipe(Schema.minItems(1)),
	selectedHouseholdIds: Schema.optional(Schema.Array(Schema.String.pipe(Schema.minLength(1)))),
	expiresAt: Schema.optional(Schema.NullOr(Schema.String))
});

const KeyIdSchema = Schema.Struct({ keyId: Schema.String.pipe(Schema.minLength(1)) });

const noStore = { 'cache-control': 'no-store' };

const readJson = async <A, I>(request: Request, schema: Schema.Schema<A, I>): Promise<A> => {
	if (Number(request.headers.get('content-length') ?? 0) > 32_768) {
		throw new McpKeyRequestError('request_too_large');
	}
	const decoded = Schema.decodeUnknownEither(schema)(await request.json().catch(() => null));
	if (Either.isLeft(decoded)) throw new McpKeyRequestError('invalid_request');
	return decoded.right;
};

const assertSelectedHouseholds = async (input: {
	database: D1Database;
	ownerUserId: string;
	activeOrganizationIds: readonly string[];
	householdIds: readonly string[];
}): Promise<void> => {
	const householdIds = [...new Set(input.householdIds)];
	if (householdIds.length === 0) throw new McpKeyRequestError('household_required');
	const live = new Set(input.activeOrganizationIds);
	if (householdIds.some((householdId) => !live.has(householdId))) {
		throw new McpKeyRequestError('household_forbidden');
	}
	const placeholders = householdIds.map(() => '?').join(', ');
	const rows = (
		await input.database
			.prepare(
				`SELECT household_id FROM household_memberships
				 WHERE workos_user_id = ? AND status = 'active'
				 AND household_id IN (${placeholders})`
			)
			.bind(input.ownerUserId, ...householdIds)
			.all<{ household_id: string }>()
	).results;
	if (rows.length !== householdIds.length) throw new McpKeyRequestError('household_forbidden');
};

const keyErrorResponse = (cause: unknown): Response => {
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
				: tag === 'McpKeyLimitError'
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

export const GET: RequestHandler = async (event) => {
	try {
		const environment = event.platform?.env;
		if (!environment?.DB) throw new Error('database_unavailable');
		const actor = await authenticateSyncSlot(event);
		return Response.json(
			{ keys: await new McpKeyRepository(environment.DB).list(actor.workosUserId) },
			{ headers: noStore }
		);
	} catch (cause) {
		return keyErrorResponse(cause);
	}
};

export const POST: RequestHandler = async (event) => {
	try {
		const environment = event.platform?.env;
		if (!environment?.DB) throw new Error('database_unavailable');
		const [actor, body] = await Promise.all([
			authenticateSyncSlot(event),
			readJson(event.request, CreateKeySchema)
		]);
		const now = new Date().toISOString();
		await assertMcpKeyManagementCapability({
			database: environment.DB,
			ownerUserId: actor.workosUserId,
			liveMemberships: actor.activeMemberships,
			now
		});
		const selectedHouseholdIds = [...new Set(body.selectedHouseholdIds ?? [])];
		if (body.grantMode === 'selected') {
			await assertSelectedHouseholds({
				database: environment.DB,
				ownerUserId: actor.workosUserId,
				activeOrganizationIds: actor.activeOrganizationIds,
				householdIds: selectedHouseholdIds
			});
		} else if (selectedHouseholdIds.length > 0) {
			throw new McpKeyRequestError('all_grant_cannot_select_households');
		}
		const expiresAt =
			body.expiresAt === undefined || body.expiresAt === null
				? null
				: canonicalMcpKeyExpiry(body.expiresAt, now);
		const created = await new McpKeyRepository(environment.DB).create({
			ownerUserId: actor.workosUserId,
			label: body.label,
			preset: (body.preset ?? null) as McpKeyPreset | null,
			grantMode: body.grantMode,
			scopes: body.scopes as readonly MaalApiScope[],
			selectedHouseholdIds,
			expiresAt,
			now
		});
		return Response.json(created, { status: 201, headers: noStore });
	} catch (cause) {
		return keyErrorResponse(cause);
	}
};

export const PUT: RequestHandler = async (event) => {
	try {
		const environment = event.platform?.env;
		if (!environment?.DB) throw new Error('database_unavailable');
		const [actor, body] = await Promise.all([
			authenticateSyncSlot(event),
			readJson(event.request, KeyIdSchema)
		]);
		const now = new Date().toISOString();
		await assertMcpKeyManagementCapability({
			database: environment.DB,
			ownerUserId: actor.workosUserId,
			liveMemberships: actor.activeMemberships,
			now
		});
		const created = await new McpKeyRepository(environment.DB).reroll(
			actor.workosUserId,
			body.keyId,
			now
		);
		if (!created) throw new McpKeyRequestError('not_found');
		return Response.json(created, { headers: noStore });
	} catch (cause) {
		return keyErrorResponse(cause);
	}
};

export const DELETE: RequestHandler = async (event) => {
	try {
		const environment = event.platform?.env;
		if (!environment?.DB) throw new Error('database_unavailable');
		const [actor, body] = await Promise.all([
			authenticateSyncSlot(event),
			readJson(event.request, KeyIdSchema)
		]);
		if (!(await new McpKeyRepository(environment.DB).revoke(actor.workosUserId, body.keyId))) {
			throw new McpKeyRequestError('not_found');
		}
		return Response.json({ revoked: true }, { headers: noStore });
	} catch (cause) {
		return keyErrorResponse(cause);
	}
};
