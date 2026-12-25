import { Either, Schema } from 'effect';

import { assertPublicRecipeUrl, readLimitedText } from '$lib/server/recipe-import/fetch.js';

import { hashMcpKey, randomMcpSecret } from '../keys.js';
import { oauthError } from './contracts.js';
import { isAllowedRedirectUri } from './redirects.js';

const MAX_METADATA_BYTES = 10_240;
const METADATA_TIMEOUT_MS = 5_000;
const MAX_REDIRECT_URIS = 20;
const MAX_CLIENT_NAME_LENGTH = 80;
const REGISTERED_CLIENT_PREFIX = 'mcpc_';
const CLIENT_SECRET_PREFIX = 'mcps_';

export interface OAuthClient {
	readonly id: string;
	readonly name: string;
	readonly redirectUris: readonly string[];
	/** The website that vouches for the name, or null when the client only claims it. */
	readonly publisher: string | null;
}

const RedirectUrisSchema = Schema.Array(Schema.String).pipe(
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
	oauthError('invalid_client', 'The client metadata document could not be used.');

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
		if (!row) throw oauthError('invalid_client', 'This client is not registered.');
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

	/** Records that a client got tokens. The nightly job deletes a client that never did after a week. */
	async touch(clientId: string, now: string): Promise<void> {
		if (isMetadataDocumentId(clientId)) return;
		await this.database
			.prepare('UPDATE mcp_oauth_clients SET last_used_at = ? WHERE id = ?')
			.bind(now, clientId)
			.run();
	}
}
