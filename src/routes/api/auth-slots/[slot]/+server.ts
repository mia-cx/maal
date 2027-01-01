import { json } from '@sveltejs/kit';
import type { AuthSlotMetadata } from '$lib/auth-slots';
import { pendingAccountDeletion } from '$lib/server/account-deletion/status.js';
import {
	authCompletionCookieName,
	authCookieOptions,
	authIdentityCookieName,
	authSlotAdapterFor,
	authSlotCookieName,
	authStatusForReason,
	discoverActiveHouseholds,
	openAuthCompletion,
	readAuthSlotConfig,
	revokeSelectedSession,
	renewSelectedSession,
	routeSlotId,
	taggedErrorResponse
} from '$lib/server/auth-slots';
import { BillingRepository } from '$lib/server/billing/repository.js';
import { readStoredMemberships } from '$lib/server/household-administration/memberships.js';
import type { RequestHandler } from './$types';

// The retained cookie is scoped to this exact slash-terminated path.
export const trailingSlash = 'always';

export const GET: RequestHandler = async (event) => {
	try {
		const slotId = routeSlotId(event);
		const sealedSession = event.cookies.get(authSlotCookieName(slotId));
		if (!sealedSession) {
			return metadataResponse({ schemaVersion: 1, authSlotId: slotId, status: 'reauthRequired' });
		}

		const adapter = authSlotAdapterFor(event.platform?.env);
		let result = await adapter.authenticate(sealedSession);
		if (!result.authenticated && authStatusForReason(result.reason) === 'stale') {
			result = await renewSelectedSession(event, slotId, adapter, sealedSession);
		}
		if (!result.authenticated) {
			return metadataResponse({
				schemaVersion: 1,
				authSlotId: slotId,
				status: authStatusForReason(result.reason)
			});
		}

		const completionCookie = event.cookies.get(authCompletionCookieName(slotId));
		let proof = null;
		if (completionCookie !== undefined) {
			event.cookies.delete(authCompletionCookieName(slotId), authCookieOptions(slotId));
			const flow = await openAuthCompletion(
				completionCookie,
				readAuthSlotConfig(event.platform?.env).cookiePassword
			);
			if (flow?.authSlotId === slotId && flow.expectedUserId === result.user.id) {
				proof = flow;
			}
		}

		const database = event.platform?.env.DB;
		if (!database) throw new TypeError('D1 is unavailable.');
		const now = new Date().toISOString() as `${string}Z`;
		const accountDeletion = await pendingAccountDeletion(database, result.user.id);
		const discover = async () => {
			const asked = await readStoredMemberships(database, { workosUserId: result.user.id });
			return discoverActiveHouseholds({
				database,
				workosUserId: result.user.id,
				liveMemberships: await adapter.listActiveMemberships(result.user.id),
				asked,
				now
			});
		};
		const households = accountDeletion ? [] : await discover();
		const paysForPlan = await new BillingRepository(database).paysForPlan(result.user.id, now);

		return metadataResponse({
			schemaVersion: 1,
			authSlotId: slotId,
			status: 'authenticated',
			workosUserId: result.user.id,
			email: result.user.email,
			firstName: result.user.firstName,
			lastName: result.user.lastName,
			profilePictureUrl: result.user.profilePictureUrl,
			featureFlags: result.featureFlags ?? [],
			verifiedAt: now,
			households,
			...(paysForPlan ? { paysForPlan } : {}),
			...(accountDeletion
				? {
						accountDeletion: {
							recoverableUntil: accountDeletion.recoverableUntil as `${string}Z`
						}
					}
				: {}),
			...(proof
				? {
						freshAuthentication: true,
						...(proof.pinResetNonce === undefined ? {} : { pinResetNonce: proof.pinResetNonce })
					}
				: {})
		});
	} catch (cause) {
		return taggedErrorResponse(cause);
	}
};

const metadataResponse = (metadata: AuthSlotMetadata): Response =>
	json(metadata, { headers: { 'cache-control': 'private, no-store' } });

export const DELETE: RequestHandler = async (event) => {
	try {
		const slotId = routeSlotId(event);
		event.cookies.delete(authCompletionCookieName(slotId), authCookieOptions(slotId));
		await revokeSelectedSession(event, slotId);
		if (event.url.searchParams.get('preserveIdentity') !== 'true') {
			event.cookies.delete(authIdentityCookieName(slotId), authCookieOptions(slotId));
		}
		return new Response(null, { status: 204 });
	} catch (cause) {
		return taggedErrorResponse(cause);
	}
};
