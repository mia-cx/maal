import { sql } from 'drizzle-orm';
import { index, primaryKey, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import { households, users } from './identity.js';

/** An uploaded picture. R2 holds its bytes under the same ID (spec §7.6). */
export const pictures = sqliteTable(
	'pictures',
	{
		id: text('id').primaryKey(),
		/** Who uploaded it. Null once their account is gone and a household still uses it. */
		ownerUserId: text('owner_user_id').references(() => users.workosUserId, {
			onDelete: 'set null'
		}),
		/** The last upload. */
		uploadedAt: text('uploaded_at').notNull(),
		/** Set while the nightly job deletes the file. Nobody sees the picture any more. */
		deletingSince: text('deleting_since')
	},
	(table) => [
		index('pictures_owner_idx').on(table.ownerUserId),
		index('pictures_deleting_idx')
			.on(table.deletingSince)
			.where(sql`${table.deletingSince} IS NOT NULL`)
	]
);

/**
 * The pictures a household may show in its own meals, each shared by its owner (spec §7.6). A meal can
 * arrive before its picture, so a row can wait for an upload. The upload removes the rows that name
 * someone else as the owner.
 */
export const householdPictures = sqliteTable(
	'household_pictures',
	{
		householdId: text('household_id')
			.notNull()
			.references(() => households.householdId, { onDelete: 'cascade' }),
		pictureId: text('picture_id').notNull(),
		/** Null once their account is gone. */
		ownerUserId: text('owner_user_id').references(() => users.workosUserId, {
			onDelete: 'set null'
		})
	},
	(table) => [
		primaryKey({ columns: [table.householdId, table.pictureId, table.ownerUserId] }),
		index('household_pictures_picture_idx').on(table.pictureId),
		index('household_pictures_owner_idx').on(table.ownerUserId)
	]
);
