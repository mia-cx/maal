import { readAuthSlotConfig } from '$lib/server/auth-slots/config.js';
import { readLimitedText, RecipeImportFetchError } from '$lib/server/recipe-import/fetch.js';

import { MAAL_API_SCOPES } from '../contracts.js';
import { McpKeyRepository } from '../keys.js';
import { OAuthClientRepository } from './clients.js';
import {
	isMcpResource,
	mcpResource,
	OAuthError,
	oauthError,
	PROTECTED_RESOURCE_METADATA_PATH,
	singleParameters
} from './contracts.js';
import { withinRateLimit } from './limits.js';
import { OAuthTokenRepository } from './tokens.js';

const MAX_BODY_BYTES = 16_384;
/** The client ID a script sends with its MCP key as the secret, for the client credentials grant. */
export const MCP_KEY_CLIENT_ID = 'maal-mcp-key';

/**
 * These endpoints use no cookies: a caller proves itself with what it sends. So any website may call
 * them, which a client that signs in from its own web page needs.
 */
const openHeaders = {
	'access-control-allow-origin': '*',
	'access-control-allow-headers': 'authorization, content-type, mcp-protocol-version',
	'access-control-allow-methods': 'GET, POST, OPTIONS',
	'access-control-max-age': '86400'
};
const secretHeaders = { ...openHeaders, 'cache-control': 'no-store', pragma: 'no-cache' };

type EndpointEnvironment = Pick<Env, 'DB' | 'MCP_CONNECT_RATE_LIMIT' | 'MCP_TOKEN_RATE_LIMIT'>;

interface EndpointContext {
	readonly request: Request;
	readonly environment: EndpointEnvironment;
	readonly origin: string;
	readonly now: string;
}

const protectedResourceMetadata = ({ origin }: EndpointContext) => ({
	resource: mcpResource(origin),
	authorization_servers: [origin],
	scopes_supported: MAAL_API_SCOPES,
	bearer_methods_supported: ['header'],
	resource_name: 'Maal'
});

const authorizationServerMetadata = ({ origin }: EndpointContext) => {
	const clientAuthentication = ['none', 'client_secret_basic', 'client_secret_post'];
	return {
		issuer: origin,
		authorization_endpoint: `${origin}/authorize`,
		token_endpoint: `${origin}/token`,
		registration_endpoint: `${origin}/register`,
		revocation_endpoint: `${origin}/revoke`,
		scopes_supported: MAAL_API_SCOPES,
		response_types_supported: ['code'],
		response_modes_supported: ['query'],
		grant_types_supported: ['authorization_code', 'refresh_token', 'client_credentials'],
		code_challenge_methods_supported: ['S256'],
		token_endpoint_auth_methods_supported: clientAuthentication,
		revocation_endpoint_auth_methods_supported: clientAuthentication,
		client_id_metadata_document_supported: true,
		authorization_response_iss_parameter_supported: true
	};
};

const readBody = async (request: Request, contentType: string): Promise<string> => {
	const sentType = request.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase();
	if (sentType !== contentType) {
		throw oauthError('invalid_request', `The content type must be ${contentType}.`);
	}
	try {
		return await readLimitedText(request, MAX_BODY_BYTES);
	} catch (cause) {
		if (!(cause instanceof RecipeImportFetchError)) throw cause;
		throw oauthError('invalid_request', 'The request is too large.');
	}
};

const readForm = async (request: Request): Promise<ReadonlyMap<string, string>> =>
	singleParameters(
		new URLSearchParams(await readBody(request, 'application/x-www-form-urlencoded'))
	);

interface ClientCredentials {
	readonly clientId: string;
	readonly secret: string | null;
}

const invalidClient = () =>
	oauthError('invalid_client', 'The client ID or client secret is wrong.');

/** Reads the client ID and secret from the Authorization header, or else from the form. */
const clientCredentials = (
	request: Request,
	form: ReadonlyMap<string, string>
): ClientCredentials => {
	const basic = /^basic ([A-Za-z0-9+/=]+)$/i.exec(request.headers.get('authorization') ?? '')?.[1];
	if (!basic) {
		const clientId = form.get('client_id');
		if (!clientId) throw oauthError('invalid_client', 'client_id is missing.');
		return { clientId, secret: form.get('client_secret') ?? null };
	}
	try {
		const decoded = atob(basic);
		const separator = decoded.indexOf(':');
		if (separator < 1) throw invalidClient();
		const part = (value: string) => decodeURIComponent(value.replaceAll('+', ' '));
		return {
			clientId: part(decoded.slice(0, separator)),
			secret: part(decoded.slice(separator + 1)) || null
		};
	} catch {
		throw invalidClient();
	}
};

const required = (form: ReadonlyMap<string, string>, name: string): string => {
	const value = form.get(name);
	if (!value) throw oauthError('invalid_request', `${name} is missing.`);
	return value;
};

/**
 * Serves scripts that only speak the client credentials grant. The MCP key is the secret, and also
 * the token: it already works only for Maal, and one place keeps deciding whether it still does.
 */
const exchangeKey = async (
	{ environment, now }: EndpointContext,
	{ clientId, secret }: ClientCredentials
) => {
	if (clientId !== MCP_KEY_CLIENT_ID || !secret) throw invalidClient();
	const key = await new McpKeyRepository(environment.DB).byRawKey(secret);
	if (!key || key.revokedAt !== null || (key.expiresAt !== null && key.expiresAt <= now)) {
		throw invalidClient();
	}
	return { access_token: secret, token_type: 'Bearer', scope: key.scopes.join(' ') };
};

const token = async (context: EndpointContext) => {
	const { request, environment, origin, now } = context;
	const form = await readForm(request);
	const grantType = required(form, 'grant_type');
	const resource = form.get('resource');
	if (resource !== undefined && !isMcpResource(resource, origin)) {
		throw oauthError('invalid_target', `Tokens from here only work for ${mcpResource(origin)}.`);
	}
	const client = clientCredentials(request, form);
	if (grantType === 'client_credentials') return exchangeKey(context, client);
	if (grantType !== 'authorization_code' && grantType !== 'refresh_token') {
		throw oauthError('unsupported_grant_type', 'Use authorization_code or refresh_token.');
	}
	const clients = new OAuthClientRepository(environment.DB);
	await clients.authenticate(client.clientId, client.secret);
	const tokens = new OAuthTokenRepository(environment.DB);
	const issued =
		grantType === 'authorization_code'
			? await tokens.exchangeCode({
					code: required(form, 'code'),
					clientId: client.clientId,
					redirectUri: form.get('redirect_uri'),
					codeVerifier: required(form, 'code_verifier'),
					now
				})
			: await tokens.refresh({
					refreshToken: required(form, 'refresh_token'),
					clientId: client.clientId,
					secret: readAuthSlotConfig(environment).cookiePassword,
					now
				});
	await clients.touch(client.clientId, now);
	return issued;
};

const revoke = async ({ request, environment, now }: EndpointContext) => {
	const form = await readForm(request);
	const client = clientCredentials(request, form);
	await new OAuthClientRepository(environment.DB).authenticate(client.clientId, client.secret);
	await new OAuthTokenRepository(environment.DB).revoke(
		required(form, 'token'),
		client.clientId,
		now
	);
	return {};
};

const register = async ({ request, environment, now }: EndpointContext) => {
	let body: unknown;
	try {
		body = JSON.parse(await readBody(request, 'application/json'));
	} catch (cause) {
		if (cause instanceof OAuthError) throw cause;
		throw oauthError('invalid_client_metadata', 'The body must be JSON.');
	}
	return new OAuthClientRepository(environment.DB).register(body, now);
};

interface Endpoint {
	readonly method: 'GET' | 'POST';
	readonly status: number;
	readonly limiter?: 'MCP_CONNECT_RATE_LIMIT' | 'MCP_TOKEN_RATE_LIMIT';
	readonly answer: (context: EndpointContext) => unknown;
}

const metadata = (answer: Endpoint['answer']): Endpoint => ({ method: 'GET', status: 200, answer });

/**
 * `/authorize`, `/token` and `/register` are also where clients of the first MCP sign-in version look
 * when they don't read the metadata.
 */
const endpoints: ReadonlyMap<string, Endpoint> = new Map([
	[PROTECTED_RESOURCE_METADATA_PATH, metadata(protectedResourceMetadata)],
	[`${PROTECTED_RESOURCE_METADATA_PATH}/mcp`, metadata(protectedResourceMetadata)],
	['/.well-known/oauth-authorization-server', metadata(authorizationServerMetadata)],
	[
		'/register',
		{ method: 'POST', status: 201, limiter: 'MCP_CONNECT_RATE_LIMIT', answer: register }
	],
	['/token', { method: 'POST', status: 200, limiter: 'MCP_TOKEN_RATE_LIMIT', answer: token }],
	['/revoke', { method: 'POST', status: 200, limiter: 'MCP_TOKEN_RATE_LIMIT', answer: revoke }]
]);

const errorResponse = (cause: unknown): Response => {
	if (cause instanceof OAuthError) {
		const unauthorized = cause.code === 'invalid_client';
		return Response.json(
			{ error: cause.code, error_description: cause.description },
			{
				status: unauthorized ? 401 : 400,
				headers: {
					...secretHeaders,
					...(unauthorized ? { 'www-authenticate': 'Basic realm="Maal MCP"' } : {})
				}
			}
		);
	}
	// The name only: a message could repeat what the client sent.
	console.error(
		JSON.stringify({
			event: 'mcp_sign_in_failed',
			error: cause instanceof Error ? cause.name : 'UnknownError'
		})
	);
	return Response.json(
		{ error: 'server_error', error_description: 'Maal could not answer. Try again later.' },
		{ status: 503, headers: secretHeaders }
	);
};

/**
 * Answers the sign-in endpoints that clients call themselves, or null for any other address. The
 * Worker calls this before SvelteKit, which refuses form posts without an `Origin` header, and
 * clients outside a browser send none.
 */
export const answerOAuthClient = async (
	request: Request,
	environment: EndpointEnvironment,
	now = new Date().toISOString()
): Promise<Response | null> => {
	const { origin, pathname } = new URL(request.url);
	const endpoint = endpoints.get(pathname);
	if (!endpoint) return null;
	if (request.method === 'OPTIONS')
		return new Response(null, { status: 204, headers: openHeaders });
	if (request.method !== endpoint.method) {
		return new Response(null, { status: 405, headers: { ...openHeaders, allow: endpoint.method } });
	}
	try {
		if (
			endpoint.limiter &&
			!(await withinRateLimit(environment[endpoint.limiter], request, pathname))
		) {
			return Response.json(
				{ error: 'temporarily_unavailable', error_description: 'Too many requests. Try later.' },
				{ status: 429, headers: { ...secretHeaders, 'retry-after': '60' } }
			);
		}
		return Response.json(await endpoint.answer({ request, environment, origin, now }), {
			status: endpoint.status,
			headers: endpoint.method === 'GET' ? openHeaders : secretHeaders
		});
	} catch (cause) {
		return errorResponse(cause);
	}
};
