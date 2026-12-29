import { Schema } from 'effect';

import type { MaalDatabase } from '$lib/client/local/database.js';
import { McpKeyRequestFailed, request } from '$lib/client/mcp-keys.js';

const OAuthClientSchema = Schema.Struct({
	id: Schema.String,
	name: Schema.String,
	redirectUris: Schema.Array(Schema.String),
	lastUsedAt: Schema.NullOr(Schema.String)
});
const CreatedOAuthClientSchema = Schema.Struct({
	secret: Schema.String,
	client: OAuthClientSchema
});

/** An OAuth client this person created, for an agent that asks for a client ID and secret. */
export type McpOAuthClient = typeof OAuthClientSchema.Type;
export type CreatedMcpOAuthClient = typeof CreatedOAuthClientSchema.Type;

const send = async (
	database: MaalDatabase,
	profileId: string,
	init: RequestInit = {}
): Promise<unknown> => {
	const { response } = await request(
		database,
		profileId,
		{ headers: { 'content-type': 'application/json' }, cache: 'no-store', ...init },
		globalThis.fetch,
		'mcp-clients'
	);
	return response.json();
};

export const listMcpOAuthClients = async (
	database: MaalDatabase,
	profileId: string
): Promise<readonly McpOAuthClient[]> =>
	Schema.decodeUnknownSync(Schema.Struct({ clients: Schema.Array(OAuthClientSchema) }))(
		await send(database, profileId)
	).clients;

/** Creates a client. Only this answer holds the secret, and nothing on the device stores it. */
export const createMcpOAuthClient = async (
	database: MaalDatabase,
	profileId: string,
	input: { name: string; redirectUris: readonly string[] }
): Promise<CreatedMcpOAuthClient> =>
	Schema.decodeUnknownSync(CreatedOAuthClientSchema)(
		await send(database, profileId, { method: 'POST', body: JSON.stringify(input) })
	);

/** Deletes a client. One that is already gone, for example from another device, counts as deleted. */
export const deleteMcpOAuthClient = async (
	database: MaalDatabase,
	profileId: string,
	clientId: string
): Promise<void> => {
	try {
		await send(database, profileId, { method: 'DELETE', body: JSON.stringify({ clientId }) });
	} catch (cause) {
		if (cause instanceof McpKeyRequestFailed && cause.safeMessage === 'not_found') return;
		throw cause;
	}
};
