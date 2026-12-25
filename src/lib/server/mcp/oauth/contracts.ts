import { Data } from 'effect';

/** The one address Maal's tokens work for: its own MCP endpoint on the host that issued them. */
export const mcpResource = (origin: string): string => `${origin}/mcp`;

export const PROTECTED_RESOURCE_METADATA_PATH = '/.well-known/oauth-protected-resource';

export type OAuthErrorCode =
	| 'invalid_request'
	| 'invalid_client'
	| 'invalid_client_metadata'
	| 'invalid_redirect_uri'
	| 'invalid_grant'
	| 'invalid_target'
	| 'unsupported_grant_type'
	| 'unsupported_response_type';

/** A refusal in the words of the OAuth specifications. The description is safe to show. */
export class OAuthError extends Data.TaggedError('OAuthError')<{
	readonly code: OAuthErrorCode;
	readonly description: string;
}> {}

export const oauthError = (code: OAuthErrorCode, description: string): OAuthError =>
	new OAuthError({ code, description });

/**
 * Whether a client asked for Maal's own MCP endpoint. The host and scheme ignore case, and one
 * trailing slash is accepted, because clients copy what the person typed.
 */
export const isMcpResource = (value: string, origin: string): boolean => {
	if (!URL.canParse(value) || value.includes('#')) return false;
	const url = new URL(value);
	return `${url.origin}${url.pathname.replace(/\/$/, '')}${url.search}` === mcpResource(origin);
};

/** Reads each parameter once. OAuth refuses a request that repeats one. */
export const singleParameters = (parameters: URLSearchParams): ReadonlyMap<string, string> => {
	const values = new Map<string, string>();
	for (const [name, value] of parameters) {
		if (values.has(name)) throw oauthError('invalid_request', `${name} is repeated.`);
		if (value) values.set(name, value);
	}
	return values;
};
