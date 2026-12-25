import type { Cookies } from '@sveltejs/kit';
import { Schema } from 'effect';

import { createAuthSlotId, isAuthSlotId } from '$lib/auth-slots/contracts.js';
import {
	AUTH_FLOW_LIFETIME_MS,
	AUTH_FLOW_MARKER_VALUE,
	authFlowCookieName,
	authFlowCookieOptions,
	callbackUrl,
	discoverActiveHouseholds,
	openPayload,
	sealAuthFlow,
	sealPayload,
	type AuthSlotAdapter
} from '$lib/server/auth-slots/index.js';
import { pendingAccountDeletion } from '$lib/server/account-deletion/status.js';

import { mcpHouseholds } from '../authorization.js';
import {
	MAAL_API_SCOPES,
	MaalApiScopeSchema,
	presetScopes,
	type MaalApiScope,
	type McpEffectiveHousehold,
	type McpKeyPreset
} from '../contracts.js';
import { OAuthClientRepository } from './clients.js';
import { isMcpResource, mcpResource, oauthError, singleParameters } from './contracts.js';
import { isRegisteredRedirect } from './redirects.js';
import { OAuthTokenRepository } from './tokens.js';

const REQUEST_AAD = new TextEncoder().encode('maal:mcp-connect-request:v1');
const IDENTITY_AAD = new TextEncoder().encode('maal:mcp-connect-identity:v1');
const REQUEST_COOKIE_PREFIX = '__Secure-maal_connect_request_';
const IDENTITY_COOKIE_PREFIX = '__Secure-maal_connect_identity_';
/** Browsers drop a cookie of more than 4096 bytes, so a longer request fails here with a reason. */
const MAX_COOKIE_VALUE_LENGTH = 3_800;

const ConnectRequestSchema = Schema.Struct({
	id: Schema.String,
	clientId: Schema.String,
	clientName: Schema.String,
	publisher: Schema.NullOr(Schema.String),
	redirectUri: Schema.String,
	state: Schema.NullOr(Schema.String),
	codeChallenge: Schema.String,
	scopes: Schema.Array(MaalApiScopeSchema),
	expiresAt: Schema.String
});

/** What a client asked for, after Maal checked the client and its redirect address. */
export type ConnectRequest = typeof ConnectRequestSchema.Type;

const ConnectIdentitySchema = Schema.Struct({
	requestId: Schema.String,
	userId: Schema.String,
	email: Schema.String,
	expiresAt: Schema.String
});

/** Who signed in to answer one connect request. */
export type ConnectIdentity = typeof ConnectIdentitySchema.Type;

const connectPath = (requestId: string): string => `/authorize/${requestId}`;

const cookieOptions = (requestId: string) =>
	({
		path: connectPath(requestId),
		httpOnly: true,
		secure: true,
		sameSite: 'lax',
		maxAge: AUTH_FLOW_LIFETIME_MS / 1_000
	}) as const;

const requestedScopes = (scope: string | undefined): readonly MaalApiScope[] => {
	const asked = new Set(scope?.split(' '));
	const known = MAAL_API_SCOPES.filter((candidate) => asked.has(candidate));
	return known.length > 0 ? known : MAAL_API_SCOPES;
};

/** Checks what a client sent to `/authorize`. Every problem stays on Maal's own page. */
const readConnectRequest = async (input: {
	url: URL;
	database: D1Database;
	now: Date;
	fetcher?: typeof fetch;
}): Promise<ConnectRequest> => {
	const parameters = singleParameters(input.url.searchParams);
	const clientId = parameters.get('client_id');
	if (!clientId) throw oauthError('invalid_request', 'client_id is missing.');
	const client = await new OAuthClientRepository(input.database).resolve(
		clientId,
		input.url.hostname,
		input.fetcher
	);
	const redirectUri =
		parameters.get('redirect_uri') ??
		(client.redirectUris.length === 1 ? client.redirectUris[0] : undefined);
	if (!redirectUri || !isRegisteredRedirect(client.redirectUris, redirectUri)) {
		throw oauthError('invalid_request', 'redirect_uri is not registered for this client.');
	}
	if (parameters.get('response_type') !== 'code') {
		throw oauthError('unsupported_response_type', 'response_type must be code.');
	}
	const codeChallenge = parameters.get('code_challenge');
	if (
		parameters.get('code_challenge_method') !== 'S256' ||
		!codeChallenge ||
		!/^[A-Za-z0-9_-]{43}$/.test(codeChallenge)
	) {
		throw oauthError('invalid_request', 'PKCE with code_challenge_method S256 is required.');
	}
	// Clients of the first MCP sign-in version send no resource. Maal has only one.
	const resource = parameters.get('resource');
	if (resource !== undefined && !isMcpResource(resource, input.url.origin)) {
		throw oauthError('invalid_target', `resource must be ${mcpResource(input.url.origin)}.`);
	}
	return {
		id: createAuthSlotId(),
		clientId,
		clientName: client.name,
		publisher: client.publisher,
		redirectUri,
		state: parameters.get('state') ?? null,
		codeChallenge,
		scopes: requestedScopes(parameters.get('scope')),
		expiresAt: new Date(input.now.getTime() + AUTH_FLOW_LIFETIME_MS).toISOString()
	};
};

/**
 * Checks a connect request, keeps it in the browser that sent it, and returns the sign-in address.
 * The person always signs in again: a profile on a shared device may be locked with a PIN, and an
 * agent keeps its access long after this browser closes.
 */
export const startConnect = async (input: {
	url: URL;
	cookies: Cookies;
	database: D1Database;
	adapter: Pick<AuthSlotAdapter, 'authorizationUrl'>;
	secret: string;
	now?: Date;
	fetcher?: typeof fetch;
}): Promise<string> => {
	const now = input.now ?? new Date();
	const request = await readConnectRequest({ ...input, now });
	const sealed = await sealPayload(request, input.secret, REQUEST_AAD);
	if (sealed.length > MAX_COOKIE_VALUE_LENGTH) {
		throw oauthError('invalid_request', 'The request is too long.');
	}
	const nonce = createAuthSlotId();
	const state = await sealAuthFlow(
		{
			schemaVersion: 1,
			authSlotId: request.id as ReturnType<typeof createAuthSlotId>,
			purpose: 'connect-agent',
			expectedUserId: null,
			returnTo: connectPath(request.id),
			nonce,
			issuedAt: now.toISOString(),
			expiresAt: request.expiresAt
		},
		input.secret
	);
	input.cookies.set(`${REQUEST_COOKIE_PREFIX}${request.id}`, sealed, cookieOptions(request.id));
	input.cookies.set(authFlowCookieName(nonce), AUTH_FLOW_MARKER_VALUE, authFlowCookieOptions());
	return input.adapter.authorizationUrl({
		redirectUri: callbackUrl(input.url.origin),
		state
	});
};

/** Remembers who signed in, for this one connect request only. */
export const rememberConnectIdentity = async (
	cookies: Cookies,
	identity: ConnectIdentity,
	secret: string
): Promise<void> => {
	cookies.set(
		`${IDENTITY_COOKIE_PREFIX}${identity.requestId}`,
		await sealPayload(identity, secret, IDENTITY_AAD),
		cookieOptions(identity.requestId)
	);
};

export interface OpenConnect {
	readonly request: ConnectRequest;
	readonly identity: ConnectIdentity;
}

/** The connect request this browser started and signed in for, or null when it ended. */
export const openConnect = async (
	cookies: Cookies,
	requestId: string,
	secret: string,
	now = new Date()
): Promise<OpenConnect | null> => {
	if (!isAuthSlotId(requestId)) return null;
	const [request, identity] = await Promise.all([
		openPayload(cookies.get(`${REQUEST_COOKIE_PREFIX}${requestId}`), secret, REQUEST_AAD),
		openPayload(cookies.get(`${IDENTITY_COOKIE_PREFIX}${requestId}`), secret, IDENTITY_AAD)
	]);
	if (!Schema.is(ConnectRequestSchema)(request) || !Schema.is(ConnectIdentitySchema)(identity)) {
		return null;
	}
	if (request.id !== requestId || identity.requestId !== requestId) return null;
	const end = now.toISOString();
	return request.expiresAt > end && identity.expiresAt > end ? { request, identity } : null;
};

export type ConnectChoices =
	| { readonly kind: 'households'; readonly households: readonly McpEffectiveHousehold[] }
	| { readonly kind: 'no-plan' }
	| { readonly kind: 'account-deletion' };

/** Which households the person can give an agent, or why there are none. */
export const connectChoices = async (input: {
	database: D1Database;
	adapter: Pick<AuthSlotAdapter, 'listActiveMemberships'>;
	userId: string;
	now?: string;
}): Promise<ConnectChoices> => {
	const now = input.now ?? new Date().toISOString();
	if (await pendingAccountDeletion(input.database, input.userId)) {
		return { kind: 'account-deletion' };
	}
	const liveMemberships = await input.adapter.listActiveMemberships(input.userId);
	// Like any sign-in, this brings Maal's copy of the person's households up to date first.
	await discoverActiveHouseholds({
		database: input.database,
		workosUserId: input.userId,
		liveMemberships,
		now
	});
	const households = await mcpHouseholds({
		database: input.database,
		ownerUserId: input.userId,
		liveMemberships,
		now
	});
	return households.length > 0 ? { kind: 'households', households } : { kind: 'no-plan' };
};

export const CONNECT_ACCESS = ['read', 'full'] as const;
export type ConnectAccess = (typeof CONNECT_ACCESS)[number];

const readOnlyScopes = ({ scopes }: ConnectRequest): readonly MaalApiScope[] => {
	if (!scopes.some((scope) => scope.endsWith(':write'))) return scopes;
	const readable = new Set(presetScopes('read_only_planner'));
	return scopes.filter((scope) => readable.has(scope));
};

/** The access levels to offer, least first. A client never gets more than it asked for. */
export const offeredAccess = (request: ConnectRequest): readonly ConnectAccess[] => {
	const readable = readOnlyScopes(request).length;
	if (readable === 0) return ['full'];
	return readable === request.scopes.length ? ['read'] : ['read', 'full'];
};

const presetFor = (scopes: readonly MaalApiScope[]): McpKeyPreset | null =>
	(['read_only_planner', 'full_access'] as const).find((preset) => {
		const expected = presetScopes(preset);
		return expected.length === scopes.length && expected.every((scope) => scopes.includes(scope));
	}) ?? null;

const clientRedirect = (
	request: ConnectRequest,
	origin: string,
	parameters: Readonly<Record<string, string>>
): string => {
	const url = new URL(request.redirectUri);
	for (const [name, value] of Object.entries(parameters)) url.searchParams.set(name, value);
	if (request.state !== null) url.searchParams.set('state', request.state);
	// Lets the client check which server answered (RFC 9207).
	url.searchParams.set('iss', origin);
	return url.href;
};

const forgetConnect = (cookies: Cookies, requestId: string): void => {
	for (const prefix of [REQUEST_COOKIE_PREFIX, IDENTITY_COOKIE_PREFIX]) {
		cookies.delete(`${prefix}${requestId}`, cookieOptions(requestId));
	}
};

/** Refuses the client and returns the address that tells it so. */
export const denyConnect = (cookies: Cookies, request: ConnectRequest, origin: string): string => {
	forgetConnect(cookies, request.id);
	return clientRedirect(request, origin, { error: 'access_denied' });
};

/** Connects the client with what the person chose, and returns the address that gives it the code. */
export const approveConnect = async (input: {
	cookies: Cookies;
	database: D1Database;
	connect: OpenConnect;
	householdIds: readonly string[];
	access: ConnectAccess;
	origin: string;
	now?: string;
}): Promise<string> => {
	const { request, identity } = input.connect;
	const scopes = input.access === 'read' ? readOnlyScopes(request) : request.scopes;
	const code = await new OAuthTokenRepository(input.database).approve({
		ownerUserId: identity.userId,
		clientId: request.clientId,
		clientName: request.clientName,
		preset: presetFor(scopes),
		scopes,
		householdIds: input.householdIds,
		resource: mcpResource(input.origin),
		redirectUri: request.redirectUri,
		codeChallenge: request.codeChallenge,
		now: input.now ?? new Date().toISOString()
	});
	forgetConnect(input.cookies, request.id);
	return clientRedirect(request, input.origin, { code });
};

/** Starts the same request over, so the person can sign in with another account. */
export const restartConnectHref = (request: ConnectRequest): string =>
	`/authorize?${new URLSearchParams({
		response_type: 'code',
		client_id: request.clientId,
		redirect_uri: request.redirectUri,
		code_challenge: request.codeChallenge,
		code_challenge_method: 'S256',
		scope: request.scopes.join(' '),
		...(request.state === null ? {} : { state: request.state })
	}).toString()}`;
