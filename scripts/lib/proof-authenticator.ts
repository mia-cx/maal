import { createHmac } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';

import type { Page } from '@playwright/test';
import type { AuthenticationResponse, WorkOS } from '@workos-inc/node';

const PERIOD_MS = 30_000;
const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

/** The six digits an authenticator app shows in one 30-second period (RFC 6238, SHA-1). */
export const totpCode = (secret: string, period: number): string => {
	const bits = [...secret.replace(/=+$/, '')]
		.map((letter) => BASE32.indexOf(letter).toString(2).padStart(5, '0'))
		.join('');
	const key = Buffer.from((bits.match(/.{8}/g) ?? []).map((byte) => Number.parseInt(byte, 2)));
	const counter = Buffer.alloc(8);
	counter.writeBigUInt64BE(BigInt(period));
	const digest = createHmac('sha1', key).update(counter).digest();
	const offset = digest[digest.length - 1]! & 15;
	return String((digest.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, '0');
};

/**
 * The authenticator app of one disposable person. WorkOS staging asks everyone for a second step,
 * so a password alone no longer signs a proof account in.
 */
export type ProofAuthenticator = {
	/** A code no sign-in used yet. WorkOS takes each code once, so this can wait up to 30 seconds. */
	readonly code: () => Promise<string>;
	readonly signIn: (input: {
		email: string;
		password: string;
		cookiePassword: string;
	}) => Promise<AuthenticationResponse>;
};

export const enrollProofAuthenticator = async (
	workos: WorkOS,
	userId: string
): Promise<ProofAuthenticator> => {
	const { authenticationFactor, authenticationChallenge } =
		await workos.multiFactorAuth.createUserAuthFactor({
			userId,
			type: 'totp',
			totpIssuer: 'Maal proof',
			totpUser: 'disposable'
		});
	let lastPeriod = 0;
	const code = async () => {
		const period = Math.max(lastPeriod + 1, Math.floor(Date.now() / PERIOD_MS));
		lastPeriod = period;
		// WorkOS accepts the next code a little early, but not the one after it.
		await sleep(Math.max(0, (period - 1) * PERIOD_MS - Date.now()));
		return totpCode(authenticationFactor.totp.secret, period);
	};
	// Until a first code is confirmed, AuthKit would show its own set-up page.
	const { valid } = await workos.multiFactorAuth.verifyChallenge({
		authenticationChallengeId: authenticationChallenge.id,
		code: await code()
	});
	if (!valid) throw new Error('WorkOS refused the first code of a proof authenticator.');

	return {
		code,
		signIn: async ({ email, password, cookiePassword }) => {
			const nextCode = await code();
			const pendingAuthenticationToken = await workos.userManagement
				.authenticateWithPassword({ email, password })
				.then(
					() => {
						throw new Error('WorkOS signed a proof account in without its second step.');
					},
					(cause: { code?: string; pendingAuthenticationToken?: string }) => {
						if (cause.code !== 'mfa_challenge' || !cause.pendingAuthenticationToken) throw cause;
						return cause.pendingAuthenticationToken;
					}
				);
			const challenge = await workos.multiFactorAuth.challengeFactor({
				authenticationFactorId: authenticationFactor.id
			});
			return workos.userManagement.authenticateWithTotp({
				code: nextCode,
				pendingAuthenticationToken,
				authenticationChallengeId: challenge.id,
				session: { sealSession: true, cookiePassword }
			});
		}
	};
};

/** Answers "Check your authenticator app" on AuthKit, which goes on by itself after the last digit. */
export const enterAuthenticatorCode = (page: Page, code: string): Promise<void> =>
	page.locator('input[name="code"]').pressSequentially(code);
