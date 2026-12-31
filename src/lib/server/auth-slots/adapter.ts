import { WorkOS } from '@workos-inc/node';
import type { AuthSlotId, AuthSlotStatus } from '$lib/auth-slots';
import type { HouseholdPermission } from '$lib/domain/household/contracts.js';
import { refundsForgivenOn, workosPlanGrant, type PlanGrant } from '$lib/domain/billing/grants.js';
import { expandWorkOSPermissions } from '$lib/domain/household/permissions.js';

export interface AuthenticatedSlot {
	readonly authenticated: true;
	readonly sessionId: string;
	readonly user: SafeWorkOSUser;
	readonly organizationId: string | null;
	readonly featureFlags?: readonly string[];
}

export interface UnauthenticatedSlot {
	readonly authenticated: false;
	readonly reason: string;
}

export interface SafeWorkOSUser {
	readonly id: string;
	readonly email: string;
	readonly firstName: string | null;
	readonly lastName: string | null;
	readonly profilePictureUrl: string | null;
}

export interface LiveWorkOSMembership {
	readonly membershipId: string;
	readonly householdId: string;
	readonly householdName: string;
	readonly roleSlug: string;
	/** Already expanded by `expandWorkOSPermissions`. */
	readonly permissions: readonly HouseholdPermission[];
	readonly directoryManaged?: boolean;
	readonly workosCreatedAt?: string;
	/** The Maal plan WorkOS user or organization metadata grants this member here, if any. */
	readonly billingGrant?: PlanGrant | undefined;
	/** The day up to which support forgave this person's refunds, in every household. */
	readonly refundsForgivenOn?: string | undefined;
}

export interface NewSlotSession extends AuthenticatedSlot {
	readonly sealedSession: string;
}

export interface AuthSlotAdapter {
	authorizationUrl(input: {
		readonly redirectUri: string;
		readonly state: string;
		readonly loginHint?: string;
		/** From an invitation email. It lets someone sign up while sign-up is closed. */
		readonly invitationToken?: string;
	}): string;
	exchangeCode(input: {
		readonly code: string;
		readonly ipAddress?: string;
		readonly userAgent?: string;
	}): Promise<NewSlotSession>;
	authenticate(sealedSession: string): Promise<AuthenticatedSlot | UnauthenticatedSlot>;
	refresh(
		sealedSession: string,
		organizationId?: string
	): Promise<NewSlotSession | UnauthenticatedSlot>;
	revoke(sessionId: string): Promise<void>;
	listActiveOrganizationIds(userId: string): Promise<readonly string[]>;
	listActiveMemberships(userId: string): Promise<readonly LiveWorkOSMembership[]>;
}

export interface AuthSlotServerConfig {
	readonly apiKey: string;
	readonly clientId: string;
	readonly cookiePassword: string;
}

/**
 * The form of a sealed session: a password number, three parts, an expiry that may be empty, a salt,
 * and a signature of 32 bytes. The library throws when the number, expiry or signature is malformed.
 * It calls other bad cookies invalid itself.
 */
const SEALED_SESSION = /^Fe26\.2\*\d+(?:\*[^*]*){3}\*(?:[1-9]\d*)?\*[^*]*\*[\w-]{43}(?:~|$)/;

export function createWorkOSAuthSlotAdapter(config: AuthSlotServerConfig): AuthSlotAdapter {
	const workos = new WorkOS(config.apiKey, { clientId: config.clientId });

	/**
	 * Uses a session cookie. The library throws for some made-up cookies, as it does when something
	 * fails here or at WorkOS. A refresh deletes the cookie of someone who is signed out, so only a
	 * cookie that never was a session may count as that.
	 */
	const withSession = async <Result>(
		sessionData: string,
		use: (session: ReturnType<WorkOS['userManagement']['loadSealedSession']>) => Promise<Result>
	): Promise<Result | UnauthenticatedSlot> => {
		try {
			return await use(
				workos.userManagement.loadSealedSession({
					sessionData,
					cookiePassword: config.cookiePassword
				})
			);
		} catch (error) {
			if (SEALED_SESSION.test(sessionData)) throw error;
			return { authenticated: false, reason: 'invalid_session_cookie' };
		}
	};

	return {
		authorizationUrl: ({ redirectUri, state, loginHint, invitationToken }) =>
			workos.userManagement.getAuthorizationUrl({
				provider: 'authkit',
				clientId: config.clientId,
				redirectUri,
				state,
				prompt: 'login',
				maxAge: 0,
				screenHint: invitationToken ? 'sign-up' : 'sign-in',
				...(invitationToken ? { invitationToken } : {}),
				...(loginHint ? { loginHint } : {})
			}),

		async exchangeCode({ code, ipAddress, userAgent }) {
			const result = await workos.userManagement.authenticateWithCode({
				code,
				clientId: config.clientId,
				session: {
					sealSession: true,
					cookiePassword: config.cookiePassword
				},
				...(ipAddress ? { ipAddress } : {}),
				...(userAgent ? { userAgent } : {})
			});

			if (!result.sealedSession) throw new Error('WorkOS did not return a sealed session');
			return {
				authenticated: true,
				sealedSession: result.sealedSession,
				sessionId: readSessionId(result.accessToken),
				organizationId: result.organizationId ?? null,
				user: toSafeUser(result.user)
			};
		},

		async authenticate(sealedSession) {
			return withSession(sealedSession, async (session) =>
				normalizeAuthenticationResult(await session.authenticate())
			);
		},

		async refresh(sealedSession, organizationId) {
			const result = await withSession(sealedSession, (session) =>
				session.refresh(organizationId ? { organizationId } : undefined)
			);

			if (!result.authenticated) return result;
			if (!result.sealedSession)
				throw new Error('WorkOS did not return a refreshed sealed session');
			return {
				authenticated: true,
				sealedSession: result.sealedSession,
				sessionId: result.sessionId,
				organizationId: result.organizationId ?? null,
				user: toSafeUser(result.user)
			};
		},

		async revoke(sessionId) {
			await workos.userManagement.revokeSession({ sessionId });
		},

		async listActiveOrganizationIds(userId) {
			return (await this.listActiveMemberships(userId)).map(({ householdId }) => householdId);
		},

		async listActiveMemberships(userId) {
			const [memberships, user] = await Promise.all([
				workos.userManagement
					.listOrganizationMemberships({ userId, statuses: ['active'] })
					.then((page) => page.autoPagination()),
				workos.userManagement.getUser(userId)
			]);
			return Promise.all(
				memberships.map(async (membership) => {
					const [role, organization] = await Promise.all([
						workos.authorization
							.getOrganizationRole(membership.organizationId, membership.role.slug)
							.catch(() => workos.authorization.getEnvironmentRole(membership.role.slug)),
						workos.organizations.getOrganization(membership.organizationId)
					]);
					return {
						billingGrant: workosPlanGrant({
							householdId: membership.organizationId,
							userMetadata: user.metadata,
							organizationMetadata: organization.metadata
						}),
						refundsForgivenOn: refundsForgivenOn(user.metadata),
						membershipId: membership.id,
						householdId: membership.organizationId,
						householdName: membership.organizationName,
						roleSlug: membership.role.slug,
						permissions: expandWorkOSPermissions(role.permissions),
						directoryManaged: membership.directoryManaged,
						workosCreatedAt: membership.createdAt
					};
				})
			);
		}
	};
}

export function authStatusForReason(reason: string): Exclude<AuthSlotStatus, 'authenticated'> {
	return reason === 'invalid_grant' || reason === 'invalid_session_cookie'
		? 'reauthRequired'
		: 'stale';
}

function normalizeAuthenticationResult(
	result: Awaited<
		ReturnType<ReturnType<WorkOS['userManagement']['loadSealedSession']>['authenticate']>
	>
): AuthenticatedSlot | UnauthenticatedSlot {
	if (!result.authenticated) return result;
	return {
		authenticated: true,
		sessionId: result.sessionId,
		organizationId: result.organizationId ?? null,
		featureFlags: result.featureFlags ?? [],
		user: toSafeUser(result.user)
	};
}

function toSafeUser(user: {
	id: string;
	email: string;
	firstName: string | null;
	lastName: string | null;
	profilePictureUrl: string | null;
}): SafeWorkOSUser {
	return {
		id: user.id,
		email: user.email,
		firstName: user.firstName,
		lastName: user.lastName,
		profilePictureUrl: user.profilePictureUrl
	};
}

function readSessionId(accessToken: string) {
	const payload = accessToken.split('.')[1];
	if (!payload) throw new Error('WorkOS access token has no payload');

	const normalized = payload
		.replaceAll('-', '+')
		.replaceAll('_', '/')
		.padEnd(Math.ceil(payload.length / 4) * 4, '=');
	const claims = JSON.parse(atob(normalized)) as { sid?: unknown };
	if (typeof claims.sid !== 'string') throw new Error('WorkOS access token has no session ID');
	return claims.sid;
}

export function selectedSlotPath(slotId: AuthSlotId) {
	return `/api/auth-slots/${slotId}/`;
}
