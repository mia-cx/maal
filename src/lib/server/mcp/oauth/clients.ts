import { Either, Schema } from 'effect';

import { assertPublicRecipeUrl, readLimitedText } from '$lib/server/recipe-import/fetch.js';

import { hashMcpKey, McpKeyRequestError, randomMcpSecret } from '../keys.js';
import { oauthError } from './contracts.js';
import { isAllowedRedirectUri } from './redirects.js';

const MAX_METADATA_BYTES = 10_240;
const METADATA_TIMEOUT_MS = 5_000;
const MAX_REDIRECT_URIS = 20;
const MAX_CLIENT_NAME_LENGTH = 80;
const REGISTERED_CLIENT_PREFIX = 'mcpc_';
const CLIENT_SECRET_PREFIX = 'mcps_';
/** How many clients one person can have at a time. */
export const OWNED_CLIENT_LIMIT = 8;

export interface OAuthClient {
	readonly id: string;
	readonly name: string;
	readonly redirectUris: readonly string[];
	/** The website that vouches for the name, or null when the client only claims it. */
	readonly publisher: string | null;
}

/** A client someone created in the settings, as they see it there. */
export interface OwnedOAuthClient {
	readonly id: string;
	readonly name: string;
	readonly redirectUris: readonly string[];
	readonly lastUsedAt: string | null;
}

export interface CreatedOwnedOAuthClient {
	readonly secret: string;
	readonly client: OwnedOAuthClient;
}

/**
 * Whether Maal accepts an address a person typed. `localhost:8787/callback` is a valid address with
 * the scheme `localhost:`, but it is always one that lost its `http://`.
 */
const isTypedRedirectUri = (value: string): boolean =>
	/^[^:/]+:\//.test(value) && isAllowedRedirectUri(value);

export const RedirectUrisSchema = Schema.Array(Schema.String).pipe(
	Schema.minItems(1),
	Schema.maxItems(MAX_REDIRECT_URIS)
);

const ClientMetadataDocumentSchema = Schema.Struct({
	client_id: Schema.String,
	client_name: Schema.String,
	redirect_uris: RedirectUrisSchema
});

const RegistrationSchema = Schema.Struct({
	client_name: Schema.optional(Schema.String),
	redirect_uris: RedirectUrisSchema,
	token_endpoint_auth_method: Schema.optional(Schema.String)
});

const StoredRedirectUrisSchema = Schema.parseJson(Schema.Array(Schema.String));

/** Removes control and text-direction characters, so a client can't disguise its name. */
const displayName = (value: string): string =>
	[...value.replace(/\p{C}/gu, ' ').replace(/\s+/g, ' ').trim()]
		.slice(0, MAX_CLIENT_NAME_LENGTH)
		.join('');

/** Whether a client ID is the web address of the client's own description. */
export const isMetadataDocumentId = (clientId: string): boolean => clientId.startsWith('https://');

const refuseDocument = () =>
	oauthError('invalid_client', 'Maal couldn’t verify the agent’s details.');

const metadataDocumentUrl = (clientId: string, ownHostname: string): URL => {
	let url: URL;
	try {
		url = assertPublicRecipeUrl(clientId);
	} catch {
		throw refuseDocument();
	}
	// `href` differs from the ID when the ID holds dot segments or another spelling of the address.
	const plain =
		url.protocol === 'https:' &&
		url.href === clientId &&
		url.pathname !== '/' &&
		url.port === '' &&
		!url.username &&
		!url.password &&
		!url.hash;
	if (!plain || url.hostname === ownHostname) throw refuseDocument();
	return url;
};

/**
 * Reads the description a client publishes at its own ID. The address comes from a stranger, so only
 * public `https` hosts are read, redirects are refused, and the time and size are capped. The
 * `global_fetch_strictly_public` flag in `wrangler.jsonc` keeps the request on the public internet,
 * also when a host name points at something behind Maal's own domain.
 */
const fetchClient = async (
	clientId: string,
	ownHostname: string,
	fetcher: typeof fetch
): Promise<OAuthClient> => {
	const url = metadataDocumentUrl(clientId, ownHostname);
	let document: unknown;
	try {
		const response = await fetcher(url, {
			redirect: 'manual',
			signal: AbortSignal.timeout(METADATA_TIMEOUT_MS),
			headers: { accept: 'application/json' }
		});
		if (response.status !== 200) throw refuseDocument();
		document = JSON.parse(await readLimitedText(response, MAX_METADATA_BYTES));
	} catch {
		throw refuseDocument();
	}
	const decoded = Schema.decodeUnknownEither(ClientMetadataDocumentSchema)(document);
	if (Either.isLeft(decoded) || decoded.right.client_id !== clientId) throw refuseDocument();
	return {
		id: clientId,
		name: displayName(decoded.right.client_name) || url.host,
		redirectUris: decoded.right.redirect_uris,
		publisher: url.host
	};
};

export class OAuthClientRepository {
	constructor(private readonly database: D1Database) {}

	/** Finds the client behind an ID: a stored registration, or the document the ID points at. */
	async resolve(
		clientId: string,
		ownHostname: string,
		fetcher: typeof fetch = fetch
	): Promise<OAuthClient> {
		if (isMetadataDocumentId(clientId)) return fetchClient(clientId, ownHostname, fetcher);
		const row = await this.database
			.prepare('SELECT name, redirect_uris FROM mcp_oauth_clients WHERE id = ?')
			.bind(clientId)
			.first<{ name: string; redirect_uris: string }>();
		if (!row) throw oauthError('invalid_client', 'This agent isn’t registered with Maal.');
		return {
			id: clientId,
			name: row.name,
			redirectUris: Schema.decodeUnknownSync(StoredRedirectUrisSchema)(row.redirect_uris),
			publisher: null
		};
	}

	/** Registers a client that asks for an ID first, as clients did before metadata documents. */
	async register(body: unknown, now: string): Promise<Record<string, unknown>> {
		const decoded = Schema.decodeUnknownEither(RegistrationSchema)(body);
		if (Either.isLeft(decoded)) {
			throw oauthError('invalid_client_metadata', 'redirect_uris must list 1 to 20 addresses.');
		}
		const { client_name: requestedName = '', redirect_uris: redirectUris } = decoded.right;
		if (!redirectUris.every(isAllowedRedirectUri)) {
			throw oauthError(
				'invalid_redirect_uri',
				'Each redirect URI must use https, http on this computer, or an app scheme.'
			);
		}
		// RFC 7591 §2: a client that names no method uses a secret in the Authorization header.
		const requestedMethod = decoded.right.token_endpoint_auth_method ?? 'client_secret_basic';
		const authMethod = ['client_secret_basic', 'client_secret_post'].includes(requestedMethod)
			? requestedMethod
			: 'none';
		const id = randomMcpSecret(REGISTERED_CLIENT_PREFIX);
		const secret = authMethod === 'none' ? null : randomMcpSecret(CLIENT_SECRET_PREFIX);
		const name = displayName(requestedName) || 'MCP client';
		await this.database
			.prepare(
				`INSERT INTO mcp_oauth_clients (id, secret_hash, name, redirect_uris, created_at)
				 VALUES (?, ?, ?, ?, ?)`
			)
			.bind(id, secret && (await hashMcpKey(secret)), name, JSON.stringify(redirectUris), now)
			.run();
		return {
			client_id: id,
			client_id_issued_at: Math.floor(Date.parse(now) / 1_000),
			...(secret ? { client_secret: secret, client_secret_expires_at: 0 } : {}),
			client_name: name,
			redirect_uris: redirectUris,
			token_endpoint_auth_method: authMethod,
			grant_types: ['authorization_code', 'refresh_token'],
			response_types: ['code']
		};
	}

	/**
	 * Creates a client for someone who sets up an agent by hand. It always has a secret, which only
	 * this answer holds. It stays until its owner deletes it.
	 */
	async createOwned(input: {
		ownerUserId: string;
		name: string;
		redirectUris: readonly string[];
		now: string;
	}): Promise<CreatedOwnedOAuthClient> {
		const name = displayName(input.name);
		if (!name) throw new McpKeyRequestError('invalid_request');
		const redirectUris = [...new Set(input.redirectUris)];
		if (!redirectUris.every(isTypedRedirectUri)) {
			throw new McpKeyRequestError('redirect_uri_refused');
		}
		const id = randomMcpSecret(REGISTERED_CLIENT_PREFIX);
		const secret = randomMcpSecret(CLIENT_SECRET_PREFIX);
		const { meta } = await this.database
			.prepare(
				`INSERT INTO mcp_oauth_clients
				 (id, owner_user_id, secret_hash, name, redirect_uris, created_at)
				 SELECT ?1, ?2, ?3, ?4, ?5, ?6
				 WHERE (SELECT COUNT(*) FROM mcp_oauth_clients WHERE owner_user_id = ?2) < ?7`
			)
			.bind(
				id,
				input.ownerUserId,
				await hashMcpKey(secret),
				name,
				JSON.stringify(redirectUris),
				input.now,
				OWNED_CLIENT_LIMIT
			)
			.run();
		if (meta.changes === 0) throw new McpKeyRequestError('client_limit');
		return { secret, client: { id, name, redirectUris, lastUsedAt: null } };
	}

	/** The clients this person created, newest first. */
	async listOwned(ownerUserId: string): Promise<readonly OwnedOAuthClient[]> {
		const { results } = await this.database
			.prepare(
				`SELECT id, name, redirect_uris, last_used_at FROM mcp_oauth_clients
				 WHERE owner_user_id = ? ORDER BY created_at DESC, id`
			)
			.bind(ownerUserId)
			.all<{ id: string; name: string; redirect_uris: string; last_used_at: string | null }>();
		return results.map((row) => ({
			id: row.id,
			name: row.name,
			redirectUris: Schema.decodeUnknownSync(StoredRedirectUrisSchema)(row.redirect_uris),
			lastUsedAt: row.last_used_at
		}));
	}

	/**
	 * Deletes a client and ends every connection made through it, also those of other people. False
	 * when this person has no such client.
	 */
	async deleteOwned(ownerUserId: string, id: string, now: string): Promise<boolean> {
		const [, deleted] = await this.database.batch([
			this.database
				.prepare(
					`UPDATE mcp_keys SET revoked_at = ?1 WHERE oauth_client_id = ?2 AND revoked_at IS NULL
					 AND EXISTS (SELECT 1 FROM mcp_oauth_clients WHERE id = ?2 AND owner_user_id = ?3)`
				)
				.bind(now, id, ownerUserId),
			this.database
				.prepare('DELETE FROM mcp_oauth_clients WHERE id = ? AND owner_user_id = ?')
				.bind(id, ownerUserId)
		]);
		return (deleted?.meta.changes ?? 0) > 0;
	}

	/**
	 * Checks who calls the token endpoint. A client without a secret is known by its ID only, and
	 * proves itself with the PKCE verifier or the refresh token it holds.
	 */
	async authenticate(clientId: string, secret: string | null): Promise<void> {
		if (isMetadataDocumentId(clientId)) return;
		const row = await this.database
			.prepare(
				`SELECT id FROM mcp_oauth_clients
				 WHERE id = ? AND (secret_hash IS NULL OR secret_hash = ?)`
			)
			.bind(clientId, secret && (await hashMcpKey(secret)))
			.first<{ id: string }>();
		if (!row) throw oauthError('invalid_client', 'The client ID or client secret is wrong.');
	}
}
