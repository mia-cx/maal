import type { Locale } from '@workos-inc/node';
import { Schema } from 'effect';
import { uuidv7 } from 'uuidv7';

import { INVITATION_DAYS } from '$lib/domain/referrals.js';
import { openPayload, sealPayload } from '$lib/server/auth-slots/flow.js';
import { queryAll } from '$lib/server/sync/d1-snapshot.js';

import { AddressRefused, type ReferralIdentity } from './identity.js';
import { findInviteLink, hasPlaceCondition, insertUser, type InviteLink } from './links.js';

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;

/** How often one address gets an email for one open place. */
const MAX_SENDS = 3;
/** The second email can go out after this, and the third after twice this. */
const SEND_AGAIN_MS = 2 * 60_000;

const HOUSEHOLD_CODE_AAD = new TextEncoder().encode('maal:household-code:v1');
const HouseholdCodeSchema = Schema.Struct({ code: Schema.String });

interface ReferralRow {
	readonly id: string;
	readonly household_code: string | null;
	readonly workos_invitation_id: string | null;
	readonly sends: number;
	readonly expires_at: string;
	readonly created_at: string;
}

interface Services {
	readonly database: D1Database;
	readonly identity: ReferralIdentity;
	/** The Worker's cookie secret. It keys what the database may not reveal. */
	readonly secret: string;
	readonly now: string;
}

/** Until when a place is held. An open one lasts an hour longer than WorkOS accepts its invitation. */
const heldUntil = (now: string): string =>
	new Date(Date.parse(now) + INVITATION_DAYS * DAY_MS + HOUR_MS).toISOString();

/** The same address on the same link gives the same key. Nobody can find the address without the secret. */
const addressKeyFor = async (secret: string, link: InviteLink, email: string): Promise<string> => {
	const encoder = new TextEncoder();
	const key = await crypto.subtle.importKey(
		'raw',
		encoder.encode(`maal:referral-address:v1:${secret}`),
		{ name: 'HMAC', hash: 'SHA-256' },
		false,
		['sign']
	);
	const source = link.householdInviteId ?? link.inviterUserId;
	const signature = await crypto.subtle.sign('HMAC', key, encoder.encode(`${source}:${email}`));
	return Array.from(new Uint8Array(signature), (byte) => byte.toString(16).padStart(2, '0')).join(
		''
	);
};

const openReferral = (
	database: D1Database,
	column: 'address_key' | 'id' | 'workos_invitation_id',
	value: string
) =>
	database
		.prepare(
			`SELECT id, household_code, workos_invitation_id, sends, expires_at, created_at
			 FROM referrals WHERE ${column} = ? AND joined_at IS NULL`
		)
		.bind(value)
		.first<ReferralRow>();

/**
 * Takes a place for this address, or takes up the one it has. `silent` means that enough emails went
 * out for now. D1 runs one write at a time, so two people never get the last place together.
 */
const holdPlace = async (
	services: Services,
	link: InviteLink,
	email: string
): Promise<ReferralRow | 'silent' | 'full'> => {
	const { database, secret, now } = services;
	const addressKey = await addressKeyFor(secret, link, email);
	const known = await openReferral(database, 'address_key', addressKey);
	const over = known !== null && known.expires_at <= now;
	if (over) await settleReferral(services, known);
	if (known && !over) {
		const nextSend = Date.parse(known.created_at) + known.sends * SEND_AGAIN_MS;
		if (known.sends >= MAX_SENDS || Date.parse(now) < nextSend) return 'silent';
		const again = await database
			.prepare(
				`UPDATE referrals SET sends = sends + 1, expires_at = ?
				 WHERE id = ? AND sends = ? AND joined_at IS NULL`
			)
			.bind(heldUntil(now), known.id, known.sends)
			.run();
		return again.meta.changes > 0 ? { ...known, sends: known.sends + 1 } : 'silent';
	}
	const id = uuidv7();
	const householdCode =
		link.householdInviteId === null
			? null
			: await sealPayload({ code: link.code }, secret, HOUSEHOLD_CODE_AAD);
	const { sql, binds } = hasPlaceCondition(link);
	const inserted = await database
		.prepare(
			`INSERT INTO referrals
			 (id, inviter_user_id, household_invite_id, household_code, address_key, expires_at, created_at)
			 SELECT ?, ?, ?, ?, ?, ?, ? WHERE ${sql}
			 ON CONFLICT(address_key) DO NOTHING`
		)
		.bind(
			id,
			link.inviterUserId,
			link.householdInviteId,
			householdCode,
			addressKey,
			heldUntil(now),
			now,
			...binds
		)
		.run();
	const held = await openReferral(database, 'address_key', addressKey);
	if (!held) return 'full';
	// Otherwise the same address arrived twice at once, and the other request sends the email.
	return inserted.meta.changes > 0 ? held : 'silent';
};

/** Gives back what `holdPlace` took, when no email went out. */
const releasePlace = async (database: D1Database, { id, sends }: ReferralRow): Promise<void> => {
	await database
		.prepare(
			sends === 1
				? 'DELETE FROM referrals WHERE id = ? AND joined_at IS NULL'
				: 'UPDATE referrals SET sends = sends - 1 WHERE id = ?'
		)
		.bind(id)
		.run();
};

/**
 * Emails someone the way in. The invitation's token goes nowhere else: whoever has it can sign up
 * with that address, and WorkOS then takes the address as verified.
 *
 * `asked` covers an address that has an account too. It gets no email, holds a place like any other,
 * and nobody is told.
 */
export const requestInvitation = async (
	services: Services,
	input: { readonly link: InviteLink; readonly email: string; readonly locale: Locale }
): Promise<'asked' | 'full' | 'refused'> => {
	const { database, identity } = services;
	const { link, locale } = input;
	const email = input.email.toLowerCase();
	const place = await holdPlace(services, link, email);
	if (place === 'silent') return 'asked';
	if (place === 'full') return 'full';
	try {
		if (place.workos_invitation_id) {
			// Ended first, so nobody can still use it between this check and the next email.
			await identity.revokeInvitation(place.workos_invitation_id);
			const before = await identity.invitation(place.workos_invitation_id);
			if (before?.state === 'accepted') {
				// Taken by the account it made. Otherwise the place is free, and this starts over.
				return (await settleReferral(services, place))
					? 'asked'
					: requestInvitation(services, input);
			}
		}
		const named = await identity.publicName(link.inviterUserId);
		const invitationId = await identity.sendInvitation({
			email,
			inviterUserId: named === null ? null : link.inviterUserId,
			// On a link's last day, `arriveByInvitation` ends the invitation together with the link.
			days: Math.max(1, link.invitationDays),
			locale
		});
		await database
			.prepare('UPDATE referrals SET workos_invitation_id = ? WHERE id = ?')
			.bind(invitationId, place.id)
			.run();
		return 'asked';
	} catch (cause) {
		await releasePlace(database, place);
		if (cause instanceof AddressRefused) return 'refused';
		throw cause;
	}
};

/** Where the link in an invitation email leads. */
export type InvitationArrival =
	| { readonly kind: 'signUp'; readonly returnTo: string; readonly referralId: string | null }
	/** Used before, so this person has an account. The household page asks them to sign in itself. */
	| { readonly kind: 'signIn'; readonly href: string }
	| { readonly kind: 'ended' };

/**
 * Reads the token from an email. It may come from the waitlist or the WorkOS dashboard, which send
 * people to the same address and have no referral.
 */
export const arriveByInvitation = async (
	services: Services,
	token: string
): Promise<InvitationArrival> => {
	const { database, identity, secret, now } = services;
	// The library puts the token in the path of its request as it is.
	if (!/^[\w-]+$/.test(token)) return { kind: 'ended' };
	const invitation = await identity.invitationByToken(token);
	if (invitation?.state !== 'pending' && invitation?.state !== 'accepted') return { kind: 'ended' };
	const stored = await database
		.prepare('SELECT household_code FROM referrals WHERE workos_invitation_id = ?')
		.bind(invitation.id)
		.first<Pick<ReferralRow, 'household_code'>>();
	const opened = await openPayload(stored?.household_code, secret, HOUSEHOLD_CODE_AAD);
	const code = Schema.is(HouseholdCodeSchema)(opened) ? opened.code : null;
	const linkEnded = code !== null && (await findInviteLink(database, code, now)) === null;
	const householdHref = code === null || linkEnded ? null : `/household?join=${code}`;
	const referral = await openReferral(database, 'workos_invitation_id', invitation.id);
	if (invitation.state === 'accepted') {
		// They may not have come back after signing up. Joining gives up the place held in their name.
		if (referral) await settleReferral(services, referral);
		return { kind: 'signIn', href: householdHref ?? '/auth/login' };
	}
	if (linkEnded) {
		await identity.revokeInvitation(invitation.id);
		return { kind: 'ended' };
	}
	return {
		kind: 'signUp',
		referralId: referral?.id ?? null,
		returnTo: householdHref ?? '/plan'
	};
};

/**
 * Closes an open place, and says whether someone took it: it is taken when the invitation made an
 * account, and free again when the invitation is over. An invitation that still works keeps it.
 */
const settleReferral = async (
	{ database, identity, now }: Omit<Services, 'secret'>,
	referral: ReferralRow,
	signedInUserId?: string
): Promise<boolean> => {
	const invitation =
		referral.workos_invitation_id && (await identity.invitation(referral.workos_invitation_id));
	const userId = signedInUserId ?? (invitation ? invitation.acceptedUserId : null);
	const user = invitation && userId ? await identity.user(userId) : null;
	// WorkOS only invites an address without an account. With another address, the account's age tells.
	const isNew =
		invitation &&
		user &&
		(user.email.toLowerCase() === invitation.email.toLowerCase() ||
			Date.parse(user.createdAt) >= Date.parse(referral.created_at));
	if (isNew) {
		const [, taken] = await database.batch([
			insertUser(database, user.id),
			database
				.prepare(
					`UPDATE referrals SET invited_user_id = ?1, joined_at = ?2, address_key = NULL,
					  expires_at = ?3
					 WHERE id = ?4 AND joined_at IS NULL
					 AND NOT EXISTS (SELECT 1 FROM referrals WHERE invited_user_id = ?1)`
				)
				// From here they have as long again to join the household.
				.bind(user.id, now, heldUntil(now), referral.id)
		]);
		if (taken!.meta.changes > 0) {
			// Otherwise the same email could let in a second person, whom nobody counts.
			if (invitation.state === 'pending') await identity.revokeInvitation(invitation.id);
			return true;
		}
	}
	if (invitation && invitation.state === 'pending') return false;
	await database
		.prepare('DELETE FROM referrals WHERE id = ? AND joined_at IS NULL')
		.bind(referral.id)
		.run();
	return false;
};

/** Counts someone who came back from signing in through an invitation email. */
export const recordArrival = async (
	services: Omit<Services, 'secret'>,
	referralId: string,
	workosUserId: string
): Promise<void> => {
	const referral = await openReferral(services.database, 'id', referralId);
	if (referral) await settleReferral(services, referral, workosUserId);
};

/**
 * Settles the places whose invitation is over. This also counts people who signed up and never came
 * back to Maal. A place that can't be settled stays taken until a later night. Someone who signed up
 * and never joined the household stops holding a use of its invite.
 */
export const settleEndedReferrals = async (
	services: Omit<Services, 'secret'>,
	limit = 200
): Promise<{ readonly settled: number; readonly failed: number }> => {
	const ended = await queryAll<ReferralRow>(
		services.database,
		`SELECT id, household_code, workos_invitation_id, sends, expires_at, created_at
		 FROM referrals WHERE joined_at IS NULL AND expires_at <= ? ORDER BY expires_at LIMIT ?`,
		services.now,
		limit
	);
	const result = { settled: 0, failed: 0 };
	for (const referral of ended) {
		try {
			await settleReferral(services, referral);
			result.settled += 1;
		} catch {
			result.failed += 1;
		}
	}
	await services.database
		.prepare(
			`UPDATE referrals SET household_code = NULL
			 WHERE joined_at IS NOT NULL AND household_code IS NOT NULL AND expires_at <= ?`
		)
		.bind(services.now)
		.run();
	return result;
};
