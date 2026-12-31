import { Data } from 'effect';
import { isAuthSlotId, type AuthSlotId } from '$lib/auth-slots';

/** `connect-agent` proves who allows an MCP client. It signs in no profile on the device. */
export type AuthFlowPurpose = 'add-profile' | 'reauthenticate' | 'connect-agent';

export const AUTH_CALLBACK_PATH = '/api/auth/callback' as const;
export const AUTH_FLOW_LIFETIME_MS = 10 * 60 * 1000;

const AUTH_FLOW_VERSION = 'v1';
const AUTH_FLOW_AAD = new TextEncoder().encode('maal:auth-flow:v1');
const AUTH_COMPLETION_AAD = new TextEncoder().encode('maal:auth-completion:v1');

export interface AuthFlow {
	readonly schemaVersion: 1;
	readonly authSlotId: AuthSlotId;
	readonly purpose: AuthFlowPurpose;
	readonly expectedUserId: string | null;
	readonly returnTo: string;
	readonly nonce: string;
	readonly pinResetNonce?: AuthSlotId;
	/** The place this person takes when they came from an invite link. */
	readonly referralId?: string;
	readonly issuedAt: string;
	readonly expiresAt: string;
}

export class AuthSlotAlreadyBound extends Data.TaggedError('AuthSlotAlreadyBound')<
	Record<never, never>
> {}

export class AuthSlotBindingMissing extends Data.TaggedError('AuthSlotBindingMissing')<
	Record<never, never>
> {}

export function expectedUserForFlow(
	purpose: Exclude<AuthFlowPurpose, 'connect-agent'>,
	boundUserId: string | null
) {
	if (purpose === 'add-profile') {
		if (boundUserId) throw new AuthSlotAlreadyBound();
		return null;
	}
	if (!boundUserId) throw new AuthSlotBindingMissing();
	return boundUserId;
}

export function sealAuthFlow(
	flow: AuthFlow,
	secret: string,
	randomValues: (bytes: Uint8Array<ArrayBuffer>) => void = fillRandomValues
) {
	return sealPayload(flow, secret, AUTH_FLOW_AAD, randomValues);
}

export function sealAuthCompletion(
	flow: AuthFlow,
	secret: string,
	randomValues: (bytes: Uint8Array<ArrayBuffer>) => void = fillRandomValues
) {
	return sealPayload(flow, secret, AUTH_COMPLETION_AAD, randomValues);
}

export function openAuthFlow(value: string | null | undefined, secret: string, now = new Date()) {
	return openAuthPayload(value, secret, AUTH_FLOW_AAD, now);
}

export function openAuthCompletion(
	value: string | null | undefined,
	secret: string,
	now = new Date()
) {
	return openAuthPayload(value, secret, AUTH_COMPLETION_AAD, now);
}

/**
 * Encrypts a value the browser carries for the server. `additionalData` names its use, so a value
 * sealed for one use never opens as another.
 */
export async function sealPayload(
	payload: unknown,
	secret: string,
	additionalData: Uint8Array<ArrayBuffer>,
	randomValues: (bytes: Uint8Array<ArrayBuffer>) => void = fillRandomValues
) {
	const iv = new Uint8Array(12);
	randomValues(iv);
	const ciphertext = await crypto.subtle.encrypt(
		{ name: 'AES-GCM', iv, additionalData },
		await flowKey(secret),
		new TextEncoder().encode(JSON.stringify(payload))
	);
	return `${AUTH_FLOW_VERSION}.${encodeBase64Url(iv)}.${encodeBase64Url(new Uint8Array(ciphertext))}`;
}

async function openAuthPayload(
	value: string | null | undefined,
	secret: string,
	additionalData: Uint8Array<ArrayBuffer>,
	now: Date
): Promise<AuthFlow | null> {
	const flow = (await openPayload(value, secret, additionalData)) as Partial<AuthFlow> | null;
	return flow && validAuthFlow(flow, now) ? flow : null;
}

/** Opens a value from `sealPayload`, or null when it was changed or sealed for another use. */
export async function openPayload(
	value: string | null | undefined,
	secret: string,
	additionalData: Uint8Array<ArrayBuffer>
): Promise<unknown> {
	if (!value) return null;
	const [version, encodedIv, encodedCiphertext, extra] = value.split('.');
	if (version !== AUTH_FLOW_VERSION || !encodedIv || !encodedCiphertext || extra) return null;

	try {
		const plaintext = await crypto.subtle.decrypt(
			{
				name: 'AES-GCM',
				iv: decodeBase64Url(encodedIv),
				additionalData
			},
			await flowKey(secret),
			decodeBase64Url(encodedCiphertext)
		);
		return JSON.parse(new TextDecoder().decode(plaintext));
	} catch {
		return null;
	}
}

export function safeReturnTo(value: string | null) {
	if (!value || !value.startsWith('/') || value.startsWith('//')) return '/';
	return value;
}

export function callbackUrl(origin: string) {
	return new URL(AUTH_CALLBACK_PATH, origin).toString();
}

function validAuthFlow(flow: Partial<AuthFlow>, now: Date): flow is AuthFlow {
	if (
		flow.schemaVersion !== 1 ||
		typeof flow.authSlotId !== 'string' ||
		!isAuthSlotId(flow.authSlotId) ||
		(flow.purpose !== 'add-profile' &&
			flow.purpose !== 'reauthenticate' &&
			flow.purpose !== 'connect-agent') ||
		!validExpectedUser(flow.purpose, flow.expectedUserId) ||
		typeof flow.returnTo !== 'string' ||
		safeReturnTo(flow.returnTo) !== flow.returnTo ||
		typeof flow.nonce !== 'string' ||
		!isAuthSlotId(flow.nonce) ||
		(flow.pinResetNonce !== undefined &&
			(typeof flow.pinResetNonce !== 'string' || !isAuthSlotId(flow.pinResetNonce))) ||
		(flow.referralId !== undefined && typeof flow.referralId !== 'string') ||
		typeof flow.issuedAt !== 'string' ||
		typeof flow.expiresAt !== 'string'
	) {
		return false;
	}

	const issuedAt = Date.parse(flow.issuedAt);
	const expiresAt = Date.parse(flow.expiresAt);
	return (
		Number.isFinite(issuedAt) &&
		Number.isFinite(expiresAt) &&
		expiresAt > issuedAt &&
		expiresAt - issuedAt <= AUTH_FLOW_LIFETIME_MS &&
		now.getTime() >= issuedAt - 60_000 &&
		now.getTime() < expiresAt
	);
}

function validExpectedUser(purpose: AuthFlowPurpose, expectedUserId: unknown) {
	return purpose === 'reauthenticate'
		? typeof expectedUserId === 'string' && expectedUserId.length > 0
		: expectedUserId === null;
}

async function flowKey(secret: string) {
	const material = await crypto.subtle.digest(
		'SHA-256',
		new TextEncoder().encode(`maal:auth-flow:v1:${secret}`)
	);
	return crypto.subtle.importKey('raw', material, 'AES-GCM', false, ['encrypt', 'decrypt']);
}

function fillRandomValues(bytes: Uint8Array<ArrayBuffer>) {
	crypto.getRandomValues(bytes);
}

function encodeBase64Url(bytes: Uint8Array) {
	let binary = '';
	for (const byte of bytes) binary += String.fromCharCode(byte);
	return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
}

function decodeBase64Url(value: string) {
	const normalized = value
		.replaceAll('-', '+')
		.replaceAll('_', '/')
		.padEnd(Math.ceil(value.length / 4) * 4, '=');
	return Uint8Array.from(atob(normalized), (character) => character.charCodeAt(0));
}
