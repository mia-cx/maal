import { index, integer, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';
import { createdAt } from './common.js';
import { users } from './identity.js';

/** The one personal invite link someone has now. A new link replaces the code, which ends the old one. */
export const referralLinks = sqliteTable(
	'referral_links',
	{
		workosUserId: text('workos_user_id')
			.primaryKey()
			.references(() => users.workosUserId, { onDelete: 'cascade' }),
		/** Readable, because its owner sees the link again on every device. */
		code: text('code').notNull(),
		createdAt: createdAt()
	},
	(table) => [uniqueIndex('referral_links_code_unique').on(table.code)]
);

/**
 * Who let whom in. A row is a place: open while an invitation waits, and taken for good once
 * `joined_at` is set. An open row that nobody used is deleted after `expires_at`.
 */
export const referrals = sqliteTable(
	'referrals',
	{
		id: text('id').primaryKey(),
		inviterUserId: text('inviter_user_id').references(() => users.workosUserId, {
			onDelete: 'set null'
		}),
		invitedUserId: text('invited_user_id').references(() => users.workosUserId, {
			onDelete: 'set null'
		}),
		/** The household invite it came through, or null for a personal link. It outlives that invite. */
		householdInviteId: text('household_invite_id'),
		/**
		 * The household's code, encrypted, so the email can lead to the household. A row that has it
		 * holds a use of the household invite. Gone once the person joined, or after `expires_at`.
		 */
		householdCode: text('household_code'),
		/** Recognizes an address that is typed again, without storing it. Gone after use. */
		addressKey: text('address_key'),
		/** Null when WorkOS refused, because the address has an account. */
		workosInvitationId: text('workos_invitation_id'),
		sends: integer('sends').notNull().default(1),
		expiresAt: text('expires_at').notNull(),
		joinedAt: text('joined_at'),
		createdAt: createdAt()
	},
	(table) => [
		uniqueIndex('referrals_address_key_unique').on(table.addressKey),
		uniqueIndex('referrals_workos_invitation_unique').on(table.workosInvitationId),
		uniqueIndex('referrals_invited_user_unique').on(table.invitedUserId),
		index('referrals_inviter_idx').on(table.inviterUserId),
		index('referrals_household_invite_idx').on(table.householdInviteId)
	]
);
