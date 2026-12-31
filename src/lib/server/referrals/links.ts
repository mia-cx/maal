import {
	createInviteCode,
	hashInviteCode,
	isInviteCode,
	normalizeInviteCode
} from '$lib/domain/household/invites.js';
import {
	HOUSEHOLD_PLACES,
	INVITATION_DAYS,
	PERSONAL_PLACES,
	type ReferralSummary
} from '$lib/domain/referrals.js';
import { HouseholdAdministrationRepository } from '$lib/server/household-administration/repository.js';
import { queryAll } from '$lib/server/sync/d1-snapshot.js';

import type { ReferralIdentity } from './identity.js';

/** A link that works now, though its places may be taken. */
export interface InviteLink {
	readonly code: string;
	readonly inviterUserId: string;
	/** Null for a personal link. */
	readonly householdInviteId: string | null;
	/** For how many whole days an invitation from this link works. It never outlasts the link. */
	readonly invitationDays: number;
}

/** What a code opens. Null when it never existed or ended, and nobody is told which. */
export const findInviteLink = async (
	database: D1Database,
	value: string,
	now: string
): Promise<InviteLink | null> => {
	if (!isInviteCode(value)) return null;
	const code = normalizeInviteCode(value);
	const personal = await database
		.prepare(
			`SELECT workos_user_id FROM referral_links WHERE code = ? AND workos_user_id NOT IN (
			  SELECT workos_user_id FROM account_deletion_requests)`
		)
		.bind(code)
		.first<{ workos_user_id: string }>();
	if (personal) {
		return {
			code,
			inviterUserId: personal.workos_user_id,
			householdInviteId: null,
			invitationDays: INVITATION_DAYS
		};
	}
	const invite = await new HouseholdAdministrationRepository(database).inviteByCodeHash(
		await hashInviteCode(code)
	);
	// An invite loses its maker 30 days after they ask to delete their account. By then it expired.
	if (!invite?.created_by_user_id || invite.revoked_at || invite.expires_at <= now) return null;
	const daysLeft = Math.floor((Date.parse(invite.expires_at) - Date.parse(now)) / 86_400_000);
	return {
		code,
		inviterUserId: invite.created_by_user_id,
		householdInviteId: invite.id,
		invitationDays: Math.min(INVITATION_DAYS, daysLeft)
	};
};

/**
 * An SQL condition: does this link have a place for one more person without an account? Open
 * invitations count, or two people could both get the last place. Uses of a household invite by
 * people who had an account count too, because they share its limit. Someone new holds a use of it
 * for as long as their row has the household's code: until they join, or give up on it.
 */
export const hasPlaceCondition = (link: InviteLink): { sql: string; binds: string[] } =>
	link.householdInviteId === null
		? {
				sql: `(SELECT COUNT(*) FROM referrals
				 WHERE inviter_user_id = ? AND household_invite_id IS NULL) < ${PERSONAL_PLACES}`,
				binds: [link.inviterUserId]
			}
		: {
				sql: `(SELECT COUNT(*) FROM referrals
				 WHERE inviter_user_id = ? AND household_invite_id IS NOT NULL) < ${HOUSEHOLD_PLACES}
				 AND EXISTS (SELECT 1 FROM household_invites invite WHERE invite.id = ?
				  AND (invite.max_uses IS NULL OR invite.max_uses > invite.uses_count + (
				   SELECT COUNT(*) FROM referrals
				   WHERE household_invite_id = invite.id AND household_code IS NOT NULL)))`,
				binds: [link.inviterUserId, link.householdInviteId]
			};

export const hasPlace = async (database: D1Database, link: InviteLink): Promise<boolean> => {
	const { sql, binds } = hasPlaceCondition(link);
	const row = await database
		.prepare(`SELECT ${sql} AS free`)
		.bind(...binds)
		.first<{ free: number }>();
	return row?.free === 1;
};

/** Someone's personal link and who used it. The first call makes the link. */
export const referralSummary = async (
	database: D1Database,
	identity: Pick<ReferralIdentity, 'publicName'>,
	workosUserId: string
): Promise<ReferralSummary> => {
	const [, , link] = await database.batch<{ code: string }>([
		insertUser(database, workosUserId),
		database
			.prepare(
				'INSERT INTO referral_links (workos_user_id, code) VALUES (?, ?) ON CONFLICT DO NOTHING'
			)
			.bind(workosUserId, createInviteCode()),
		database.prepare('SELECT code FROM referral_links WHERE workos_user_id = ?').bind(workosUserId)
	]);
	const places = await queryAll<{ invited_user_id: string | null; joined_at: string | null }>(
		database,
		`SELECT invited_user_id, joined_at FROM referrals
		 WHERE inviter_user_id = ? AND household_invite_id IS NULL ORDER BY joined_at`,
		workosUserId
	);
	const joined = places.filter(({ joined_at }) => joined_at !== null);
	return {
		code: link!.results[0]!.code,
		joined: await Promise.all(
			joined.map(({ invited_user_id: id }) =>
				// Without WorkOS the places still show, with nobody's name.
				id === null ? null : identity.publicName(id).catch(() => null)
			)
		),
		waiting: places.length - joined.length
	};
};

/** Gives someone a new personal link. The old one opens nothing from then on. */
export const replaceReferralLink = async (
	database: D1Database,
	workosUserId: string
): Promise<void> => {
	await database.batch([
		insertUser(database, workosUserId),
		database
			.prepare(
				`INSERT INTO referral_links (workos_user_id, code) VALUES (?, ?)
				 ON CONFLICT(workos_user_id) DO UPDATE SET
				  code = excluded.code, created_at = excluded.created_at`
			)
			.bind(workosUserId, createInviteCode())
	]);
};

/** Only people in a household have a row already. */
export const insertUser = (database: D1Database, workosUserId: string): D1PreparedStatement =>
	database
		.prepare('INSERT INTO users (workos_user_id) VALUES (?) ON CONFLICT DO NOTHING')
		.bind(workosUserId);
