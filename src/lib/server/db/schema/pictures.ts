import { index, integer, primaryKey, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import { createdAt, enumCheck } from './common.js';
import { pictureTypeValues } from './enums.js';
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
		contentType: text('content_type', { enum: pictureTypeValues }).notNull(),
		bytes: integer('bytes').notNull(),
		createdAt: createdAt()
	},
	(table) => [
		index('pictures_owner_idx').on(table.ownerUserId),
		enumCheck('pictures_content_type_check', table.contentType, pictureTypeValues)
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
