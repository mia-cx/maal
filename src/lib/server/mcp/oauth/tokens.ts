import { uuidv7 } from 'uuidv7';

import { MCP_ACCESS_TOKEN_PREFIX, type MaalApiScope, type McpKeyPreset } from '../contracts.js';
import { decodeScopes, hashMcpKey, McpKeyRepository, randomMcpSecret } from '../keys.js';
import { oauthError } from './contracts.js';

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;
const CODE_PREFIX = 'mcode_';
const REFRESH_TOKEN_PREFIX = 'mrt_';
/** Long enough to paste the address back into a terminal, as some command-line clients ask for. */
export const CODE_LIFETIME_MS = 10 * MINUTE_MS;
export const ACCESS_TOKEN_LIFETIME_MS = 60 * MINUTE_MS;
/** An agent nobody uses for this long has to connect again. Every renewal starts it over. */
export const CONNECTION_IDLE_LIFETIME_MS = 90 * DAY_MS;
/**
 * How long a refresh token still works after its first use. Clients renew twice at once, or lose the
 * reply and try again. Any later use means someone else has a copy.
 */
export const REFRESH_RETRY_WINDOW_MS = MINUTE_MS;
/** How long a used token stays on record to notice that second use. */
const USED_TOKEN_RETENTION_MS = 7 * DAY_MS;
const NEVER_CONNECTED_CLIENT_RETENTION_MS = 7 * DAY_MS;
const IDLE_CLIENT_RETENTION_MS = 90 * DAY_MS;
/** Longer than a connect request lives, so an answered one can't be answered again. */
const ANSWER_RETENTION_MS = DAY_MS;

export interface OAuthTokenResponse {
	readonly access_token: string;
	readonly token_type: 'Bearer';
	readonly expires_in: number;
	readonly refresh_token: string;
	readonly scope: string;
}

interface TokenRow {
	connection_id: string;
	resource: string;
	redirect_uri: string | null;
	code_challenge: string | null;
	expires_at: string;
	used_at: string | null;
	owner_user_id: string;
	oauth_client_id: string;
	revoked_at: string | null;
}

const later = (now: string, milliseconds: number): string =>
	new Date(Date.parse(now) + milliseconds).toISOString();

const base64Url = (bytes: ArrayBuffer): string =>
	btoa(String.fromCharCode(...new Uint8Array(bytes)))
		.replaceAll('+', '-')
		.replaceAll('/', '_')
		.replaceAll('=', '');

const pkceChallenge = async (verifier: string): Promise<string> =>
	base64Url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));

/**
 * The refresh token that replaces `refreshToken`. It is computed, so a client that asks twice gets
 * the same one, and Maal never has to store it. Only the server's secret can compute it, through a
 * key that serves nothing else.
 */
const nextRefreshToken = async (refreshToken: string, secret: string): Promise<string> => {
	const encoder = new TextEncoder();
	const key = await crypto.subtle.deriveKey(
		{
			name: 'HKDF',
			hash: 'SHA-256',
			salt: new Uint8Array(),
			info: encoder.encode('maal:mcp-refresh-token:v1')
		},
		await crypto.subtle.importKey('raw', encoder.encode(secret), 'HKDF', false, ['deriveKey']),
		{ name: 'HMAC', hash: 'SHA-256' },
		false,
		['sign']
	);
	return `${REFRESH_TOKEN_PREFIX}${base64Url(
		await crypto.subtle.sign('HMAC', key, encoder.encode(refreshToken))
	)}`;
};

export class OAuthTokenRepository {
	private readonly keys: McpKeyRepository;

	constructor(private readonly database: D1Database) {
		this.keys = new McpKeyRepository(database);
	}

	/**
	 * Stores what the person allowed and returns the one-time code the client trades for tokens. The
	 * answer, the connection, and the code are written together. Returns null when the request already
	 * had an answer.
	 */
	async approve(input: {
		requestId: string;
		ownerUserId: string;
		clientId: string;
		clientName: string;
		preset: McpKeyPreset | null;
		scopes: readonly MaalApiScope[];
		householdIds: readonly string[];
		resource: string;
		redirectUri: string;
		codeChallenge: string;
		now: string;
	}): Promise<string | null> {
		const expiresAt = later(input.now, CODE_LIFETIME_MS);
		const connectionId = uuidv7();
		const code = randomMcpSecret(CODE_PREFIX);
		const [answer] = await this.database.batch([
			this.answer(input.requestId, connectionId, input.now),
			...(await this.keys.connectStatements({ ...input, connectionId, expiresAt })),
			this.database
				.prepare(
					`INSERT INTO mcp_oauth_tokens
					 (token_hash, connection_id, kind, resource, redirect_uri, code_challenge, created_at,
					  expires_at)
					 SELECT ?1, ?2, 'code', ?3, ?4, ?5, ?6, ?7
					 WHERE EXISTS (SELECT 1 FROM mcp_keys WHERE id = ?2)`
				)
				.bind(
					await hashMcpKey(code),
					connectionId,
					input.resource,
					input.redirectUri,
					input.codeChallenge,
					input.now,
					expiresAt
				)
		]);
		return answer?.meta.changes ? code : null;
	}

	/** Records that the person refused. False when the request already had an answer. */
	async deny(requestId: string, now: string): Promise<boolean> {
		return (await this.answer(requestId, null, now).run()).meta.changes > 0;
	}

	/** Claims the one answer a request gets. A later claim changes nothing. */
	private answer(requestId: string, connectionId: string | null, now: string): D1PreparedStatement {
		return this.database
			.prepare(
				`INSERT INTO mcp_oauth_answers (request_id, connection_id, answered_at)
				 VALUES (?, ?, ?) ON CONFLICT (request_id) DO NOTHING`
			)
			.bind(requestId, connectionId, now);
	}

	async exchangeCode(input: {
		code: string;
		clientId: string;
		redirectUri: string | undefined;
		codeVerifier: string;
		now: string;
	}): Promise<OAuthTokenResponse> {
		const refused = oauthError('invalid_grant', 'The code is wrong, used, or expired.');
		const hash = await hashMcpKey(input.code);
		const row = await this.find(hash, 'code');
		if (
			!row ||
			row.oauth_client_id !== input.clientId ||
			row.expires_at <= input.now ||
			// OAuth 2.1 clients leave the redirect URI out here. When it is sent, it must match.
			(input.redirectUri !== undefined && row.redirect_uri !== input.redirectUri) ||
			row.code_challenge !== (await pkceChallenge(input.codeVerifier))
		) {
			throw refused;
		}
		const tokens = await this.issue(row, hash, randomMcpSecret(REFRESH_TOKEN_PREFIX), input.now);
		if (tokens) return tokens;
		// The code was used before, so its tokens may be in the wrong hands.
		await this.disconnect(row, input.now);
		throw refused;
	}

	async refresh(input: {
		refreshToken: string;
		clientId: string;
		/** The server secret that the next token is computed from. */
		secret: string;
		now: string;
	}): Promise<OAuthTokenResponse> {
		const refused = oauthError('invalid_grant', 'The refresh token is wrong, used, or expired.');
		const hash = await hashMcpKey(input.refreshToken);
		const row = await this.find(hash, 'refresh');
		if (!row || row.oauth_client_id !== input.clientId || row.expires_at <= input.now) {
			throw refused;
		}
		if (row.used_at !== null && later(row.used_at, REFRESH_RETRY_WINDOW_MS) <= input.now) {
			await this.disconnect(row, input.now);
			throw refused;
		}
		const next = await nextRefreshToken(input.refreshToken, input.secret);
		const tokens = await this.issue(row, hash, next, input.now);
		// Only when the server secret changed between the first use and the retry. Nobody did anything
		// wrong, so the connection stays.
		if (!tokens) throw refused;
		return tokens;
	}

	/** Ends the connection a code or token belongs to. Says nothing when it belongs to nobody. */
	async revoke(token: string, clientId: string, now: string): Promise<void> {
		const row = await this.find(await hashMcpKey(token));
		if (row && row.oauth_client_id === clientId) await this.disconnect(row, now);
	}

	private find(hash: string, kind?: 'code' | 'refresh'): Promise<TokenRow | null> {
		return this.database
			.prepare(
				`SELECT token.connection_id, token.resource, token.redirect_uri, token.code_challenge,
				        token.expires_at, token.used_at, connection.owner_user_id,
				        connection.oauth_client_id, connection.revoked_at
				 FROM mcp_oauth_tokens token JOIN mcp_keys connection ON connection.id = token.connection_id
				 WHERE token.token_hash = ?1 AND connection.revoked_at IS NULL
				 AND (?2 IS NULL OR token.kind = ?2)`
			)
			.bind(hash, kind ?? null)
			.first<TokenRow>();
	}

	private disconnect(row: TokenRow, now: string): Promise<boolean> {
		return this.keys.revoke(row.owner_user_id, row.connection_id, now);
	}

	/**
	 * Uses up a code or refresh token and stores what replaces it, in one step. Only the first use
	 * stores `refreshToken`, so one line of refresh tokens remains. A later use gets an access token
	 * only if it brings that same `refreshToken`, and null otherwise.
	 *
	 * Nothing else may touch D1 before the answer: if that failed, the client would never get its tokens,
	 * and its retry would look like a stolen code.
	 */
	private async issue(
		row: TokenRow,
		presentedHash: string,
		refreshToken: string,
		now: string
	): Promise<OAuthTokenResponse | null> {
		const accessToken = randomMcpSecret(MCP_ACCESS_TOKEN_PREFIX);
		const refreshHash = await hashMcpKey(refreshToken);
		const connectionExpiresAt = later(now, CONNECTION_IDLE_LIFETIME_MS);
		const [, , issued, , , connection] = await this.database.batch<{ scopes: string }>([
			this.database
				.prepare(
					`INSERT INTO mcp_oauth_tokens
					 (token_hash, connection_id, kind, resource, created_at, expires_at)
					 SELECT ?1, ?2, 'refresh', ?3, ?4, ?5
					 WHERE EXISTS (SELECT 1 FROM mcp_oauth_tokens WHERE token_hash = ?6 AND used_at IS NULL)`
				)
				.bind(
					refreshHash,
					row.connection_id,
					row.resource,
					now,
					connectionExpiresAt,
					presentedHash
				),
			this.database
				.prepare('UPDATE mcp_oauth_tokens SET used_at = ? WHERE token_hash = ? AND used_at IS NULL')
				.bind(now, presentedHash),
			this.database
				.prepare(
					`INSERT INTO mcp_oauth_tokens
					 (token_hash, connection_id, kind, resource, created_at, expires_at)
					 SELECT ?1, ?2, 'access', ?3, ?4, ?5
					 WHERE EXISTS (SELECT 1 FROM mcp_oauth_tokens WHERE token_hash = ?6)`
				)
				.bind(
					await hashMcpKey(accessToken),
					row.connection_id,
					row.resource,
					now,
					later(now, ACCESS_TOKEN_LIFETIME_MS),
					refreshHash
				),
			this.database
				.prepare('UPDATE mcp_keys SET expires_at = ? WHERE id = ? AND revoked_at IS NULL')
				.bind(connectionExpiresAt, row.connection_id),
			// The nightly job deletes a registration that never got tokens after a week.
			this.database
				.prepare(
					`UPDATE mcp_oauth_clients SET last_used_at = ?1
					 WHERE id = ?2 AND EXISTS (SELECT 1 FROM mcp_oauth_tokens WHERE token_hash = ?3)`
				)
				.bind(now, row.oauth_client_id, refreshHash),
			this.database
				.prepare('SELECT scopes FROM mcp_keys WHERE id = ? AND revoked_at IS NULL')
				.bind(row.connection_id)
		]);
		if (!issued?.meta.changes) return null;
		const scopes = connection?.results[0]?.scopes;
		if (scopes === undefined) throw oauthError('invalid_grant', 'This agent was disconnected.');
		return {
			access_token: accessToken,
			token_type: 'Bearer',
			expires_in: ACCESS_TOKEN_LIFETIME_MS / 1_000,
			refresh_token: refreshToken,
			scope: decodeScopes(scopes).join(' ')
		};
	}
}

/**
 * Deletes ended connections, spent tokens, and clients that registered themselves and that nobody
 * connects with. A client with an owner stays, because its ID and secret are saved somewhere.
 */
export const purgeEndedMcpSignIns = async (database: D1Database, now: string): Promise<void> => {
	await database.batch([
		database
			.prepare('DELETE FROM mcp_oauth_tokens WHERE expires_at <= ? OR used_at <= ?')
			.bind(now, later(now, -USED_TOKEN_RETENTION_MS)),
		database
			.prepare(
				`DELETE FROM mcp_keys WHERE oauth_client_id IS NOT NULL
				 AND (revoked_at IS NOT NULL OR expires_at <= ?)`
			)
			.bind(now),
		database
			.prepare('DELETE FROM mcp_oauth_answers WHERE answered_at <= ?')
			.bind(later(now, -ANSWER_RETENTION_MS)),
		database
			.prepare(
				`DELETE FROM mcp_oauth_clients
				 WHERE owner_user_id IS NULL
				 AND (last_used_at <= ? OR (last_used_at IS NULL AND created_at <= ?))
				 AND NOT EXISTS (
				   SELECT 1 FROM mcp_keys WHERE mcp_keys.oauth_client_id = mcp_oauth_clients.id
				 )`
			)
			.bind(later(now, -IDLE_CLIENT_RETENTION_MS), later(now, -NEVER_CONNECTED_CLIENT_RETENTION_MS))
	]);
};
