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
		/** The last upload, or when a household started waiting for one from someone who left. */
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

/** The pictures a household keeps seeing in its meals after their owner left (spec §7.6). */
export const householdPictures = sqliteTable(
	'household_pictures',
	{
		householdId: text('household_id')
			.notNull()
			.references(() => households.householdId, { onDelete: 'cascade' }),
		pictureId: text('picture_id')
			.notNull()
			.references(() => pictures.id, { onDelete: 'cascade' })
	},
	(table) => [
		primaryKey({ columns: [table.householdId, table.pictureId] }),
		index('household_pictures_picture_idx').on(table.pictureId)
	]
);
