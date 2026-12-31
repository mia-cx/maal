import { NotFoundException, WorkOS, type Invitation, type Locale } from '@workos-inc/node';
import { Data, Schema } from 'effect';

import { nameWithoutAddress } from '$lib/domain/household/administration.js';
import { INVITATION_DAYS } from '$lib/domain/referrals.js';
import { readAuthSlotConfig } from '$lib/server/auth-slots/config.js';

/** WorkOS can't email this address, for example because its domain takes no mail. */
export class AddressRefused extends Data.TaggedError('AddressRefused')<Record<never, never>> {}

export type ReferralIdentity = ReturnType<typeof createReferralIdentity>;

/** The parts of the library's errors that say why WorkOS refused. */
const WorkOSRefusalSchema = Schema.Struct({
	status: Schema.Number,
	code: Schema.optional(Schema.String),
	errors: Schema.optional(Schema.Array(Schema.Struct({ code: Schema.optional(Schema.String) })))
});

/** The reason and HTTP status of a refusal. WorkOS puts some reasons in the first field error. */
const refusalOf = (cause: unknown): { status?: number; code?: string | undefined } => {
	if (!Schema.is(WorkOSRefusalSchema)(cause)) return {};
	const { status, code, errors } = cause;
	const general = code === undefined || code === 'invalid_request_parameters';
	return { status, code: general ? (errors?.[0]?.code ?? code) : code };
};

const unlessMissing = async <A>(call: Promise<A>): Promise<A | null> => {
	try {
		return await call;
	} catch (cause) {
		if (cause instanceof NotFoundException) return null;
		throw cause;
	}
};

/** What the invite links need from WorkOS. */
export const createReferralIdentity = (workos: WorkOS) => {
	const users = workos.userManagement;

	/** Ends an invitation. One that was used, ended or expired already stays as it is. */
	const revokeInvitation = async (invitationId: string): Promise<void> => {
		try {
			await unlessMissing(users.revokeInvitation(invitationId));
		} catch (cause) {
			if (refusalOf(cause).code !== 'invite_not_pending') throw cause;
		}
	};

	/** Ends what another link, the waitlist or the dashboard sent. WorkOS allows one at a time. */
	const revokeOpenInvitations = async (email: string): Promise<void> => {
		const open = await (await users.listInvitations({ email })).autoPagination();
		for (const { id, state, organizationId } of open) {
			if (state === 'pending' && organizationId === null) await revokeInvitation(id);
		}
	};

	return {
		revokeInvitation,
		/** Someone's name, or null when they have none or when it is an email address. */
		async publicName(workosUserId: string): Promise<string | null> {
			const user = await unlessMissing(users.getUser(workosUserId));
			const name = [user?.firstName, user?.lastName].filter(Boolean).join(' ');
			return name ? nameWithoutAddress(name) : null;
		},
		/** Someone's account, only to tell whether an invitation made it. */
		user: (workosUserId: string) => unlessMissing(users.getUser(workosUserId)),
		invitation: (invitationId: string): Promise<Invitation | null> =>
			unlessMissing(users.getInvitation(invitationId)),
		invitationByToken: (token: string): Promise<Invitation | null> =>
			unlessMissing(users.findInvitationByToken(token)),
		/** Emails an invitation and returns its ID, or null when the address already has an account. */
		async sendInvitation(input: {
			readonly email: string;
			/** The email names this person, so leave out anyone without a name. */
			readonly inviterUserId: string | null;
			readonly locale: Locale;
		}): Promise<string | null> {
			const send = () =>
				users.sendInvitation({
					email: input.email,
					expiresInDays: INVITATION_DAYS,
					locale: input.locale,
					...(input.inviterUserId ? { inviterUserId: input.inviterUserId } : {})
				});
			try {
				const { id } = await send().catch(async (cause: unknown) => {
					if (refusalOf(cause).code !== 'email_already_invited') throw cause;
					await revokeOpenInvitations(input.email);
					return send();
				});
				return id;
			} catch (cause) {
				const { code, status } = refusalOf(cause);
				if (code === 'user_already_exists') return null;
				if (status === 400 || status === 422) throw new AddressRefused();
				throw cause;
			}
		}
	};
};

export const referralIdentityFor = (environment?: unknown): ReferralIdentity => {
	const { apiKey, clientId } = readAuthSlotConfig(environment);
	return createReferralIdentity(new WorkOS(apiKey, { clientId }));
};
