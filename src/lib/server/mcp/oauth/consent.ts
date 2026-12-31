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
import { readStoredMemberships } from '$lib/server/household-administration/memberships.js';

import { mcpHouseholds } from '../authorization.js';
import { MAAL_API_SCOPES, type MaalApiScope, type McpEffectiveHousehold } from '../contracts.js';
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
	wantsFullAccess: Schema.Boolean,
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

export const CONNECT_ACCESS = ['read', 'full'] as const;
/** What the person can give an agent. The page describes exactly these two. */
export type ConnectAccess = (typeof CONNECT_ACCESS)[number];

const accessScopes: Readonly<Record<ConnectAccess, readonly MaalApiScope[]>> = {
	read: MAAL_API_SCOPES.filter((scope) => scope.endsWith(':read')),
	full: MAAL_API_SCOPES
};

/** Whether a client may be offered full access: it named no scopes, or one that changes something. */
const wantsFullAccess = (scope: string | undefined): boolean => {
	if (scope === undefined) return true;
	const asked = new Set(scope.split(' '));
	return MAAL_API_SCOPES.some((known) => known.endsWith(':write') && asked.has(known));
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
	if (!clientId) throw oauthError('invalid_request', 'The agent didn’t send its client ID.');
	const client = await new OAuthClientRepository(input.database).resolve(
		clientId,
		input.url.hostname,
		input.fetcher
	);
	const redirectUri =
		parameters.get('redirect_uri') ??
		(client.redirectUris.length === 1 ? client.redirectUris[0] : undefined);
	if (!redirectUri || !isRegisteredRedirect(client.redirectUris, redirectUri)) {
		throw oauthError('invalid_request', 'The agent didn’t give a registered return address.');
	}
	if (parameters.get('response_type') !== 'code') {
		throw oauthError('unsupported_response_type', 'The agent needs to ask for a sign-in code.');
	}
	const codeChallenge = parameters.get('code_challenge');
	if (
		parameters.get('code_challenge_method') !== 'S256' ||
		!codeChallenge ||
		!/^[A-Za-z0-9_-]{43}$/.test(codeChallenge)
	) {
		throw oauthError('invalid_request', 'The agent needs to use PKCE with S256 to sign in.');
	}
	// Clients of the first MCP sign-in version send no resource. Maal has only one.
	const resource = parameters.get('resource');
	if (resource !== undefined && !isMcpResource(resource, input.url.origin)) {
		throw oauthError(
			'invalid_target',
			`The agent needs to use ${mcpResource(input.url.origin)} as the server address.`
		);
	}
	return {
		id: createAuthSlotId(),
		clientId,
		clientName: client.name,
		publisher: client.publisher,
		redirectUri,
		state: parameters.get('state') ?? null,
		codeChallenge,
		wantsFullAccess: wantsFullAccess(parameters.get('scope')),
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
	const asked = await readStoredMemberships(input.database, { workosUserId: input.userId });
	const liveMemberships = await input.adapter.listActiveMemberships(input.userId);
	// Like any sign-in, this brings Maal's copy of the person's households up to date first.
	await discoverActiveHouseholds({
		database: input.database,
		workosUserId: input.userId,
		liveMemberships,
		asked,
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

/** The access levels to offer, least first. The page chooses the first one. */
export const offeredAccess = (request: ConnectRequest): readonly ConnectAccess[] =>
	request.wantsFullAccess ? CONNECT_ACCESS : ['read'];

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

/** Refuses the client and returns the address that tells it so, or null after an earlier answer. */
export const denyConnect = async (input: {
	cookies: Cookies;
	database: D1Database;
	request: ConnectRequest;
	origin: string;
	now?: string;
}): Promise<string | null> => {
	const denied = await new OAuthTokenRepository(input.database).deny(
		input.request.id,
		input.now ?? new Date().toISOString()
	);
	forgetConnect(input.cookies, input.request.id);
	return denied ? clientRedirect(input.request, input.origin, { error: 'access_denied' }) : null;
};

/**
 * Connects the client with what the person chose, and returns the address that gives it the code, or
 * null after an earlier answer.
 */
export const approveConnect = async (input: {
	cookies: Cookies;
	database: D1Database;
	connect: OpenConnect;
	householdIds: readonly string[];
	access: ConnectAccess;
	origin: string;
	now?: string;
}): Promise<string | null> => {
	const { request, identity } = input.connect;
	const code = await new OAuthTokenRepository(input.database).approve({
		requestId: request.id,
		ownerUserId: identity.userId,
		clientId: request.clientId,
		clientName: request.clientName,
		preset: input.access === 'full' ? 'full_access' : null,
		scopes: accessScopes[input.access],
		householdIds: input.householdIds,
		resource: mcpResource(input.origin),
		redirectUri: request.redirectUri,
		codeChallenge: request.codeChallenge,
		now: input.now ?? new Date().toISOString()
	});
	forgetConnect(input.cookies, request.id);
	return code ? clientRedirect(request, input.origin, { code }) : null;
};

/** Starts the same request over, so the person can sign in with another account. */
export const restartConnectHref = (request: ConnectRequest): string =>
	`/authorize?${new URLSearchParams({
		response_type: 'code',
		client_id: request.clientId,
		redirect_uri: request.redirectUri,
		code_challenge: request.codeChallenge,
		code_challenge_method: 'S256',
		scope: accessScopes[request.wantsFullAccess ? 'full' : 'read'].join(' '),
		...(request.state === null ? {} : { state: request.state })
	}).toString()}`;
