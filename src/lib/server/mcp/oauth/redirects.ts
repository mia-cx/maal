const loopbackHosts = new Set(['localhost', '127.0.0.1', '[::1]']);

/** Schemes a browser or the system runs, reads, or sends itself, instead of opening the client's app. */
const refusedSchemes = new Set([
	'about:',
	'blob:',
	'chrome:',
	'data:',
	'file:',
	'filesystem:',
	'ftp:',
	'intent:',
	'javascript:',
	'mailto:',
	'sms:',
	'tel:',
	'vbscript:',
	'view-source:',
	'ws:',
	'wss:'
]);

const MAX_REDIRECT_URI_LENGTH = 2_048;

export const isLoopbackRedirect = (url: URL): boolean =>
	url.protocol === 'http:' && loopbackHosts.has(url.hostname);

/**
 * Whether Maal may ever send a code to this address: `https`, `http` on the person's own computer,
 * or a desktop app's own scheme such as `cursor://`.
 */
export const isAllowedRedirectUri = (value: string): boolean => {
	if (value.length > MAX_REDIRECT_URI_LENGTH || value.includes('#') || !URL.canParse(value)) {
		return false;
	}
	const url = new URL(value);
	if (url.username || url.password) return false;
	if (url.protocol === 'http:') return isLoopbackRedirect(url);
	return !refusedSchemes.has(url.protocol);
};

const withoutPort = (url: URL): string => {
	const copy = new URL(url);
	copy.port = '';
	return copy.href;
};

/**
 * Whether the client registered exactly this address. Only the port of an address on the person's
 * own computer may differ, because command-line clients listen on a random one (RFC 8252 §7.3).
 */
export const isRegisteredRedirect = (registered: readonly string[], requested: string): boolean => {
	if (!isAllowedRedirectUri(requested)) return false;
	if (registered.includes(requested)) return true;
	const url = new URL(requested);
	if (!isLoopbackRedirect(url)) return false;
	return registered.some((candidate) => {
		if (!isAllowedRedirectUri(candidate)) return false;
		const known = new URL(candidate);
		return isLoopbackRedirect(known) && withoutPort(known) === withoutPort(url);
	});
};

export type RedirectDestination =
	| { readonly kind: 'website'; readonly host: string }
	| { readonly kind: 'computer'; readonly host: string }
	| { readonly kind: 'app'; readonly scheme: string };

/** What the person is told about where the client sends them back to. */
export const describeRedirect = (redirectUri: string): RedirectDestination => {
	const url = new URL(redirectUri);
	if (isLoopbackRedirect(url)) return { kind: 'computer', host: url.host };
	if (url.protocol === 'https:') return { kind: 'website', host: url.host };
	return { kind: 'app', scheme: url.protocol.replace(':', '') };
};
