import { MAX_PICTURES_PER_PERSON, PICTURE_SCHEME, type PictureType } from '$lib/domain/pictures.js';
import { JSON_IDS, queryAll } from '$lib/server/sync/d1-snapshot.js';

/** A picture can reach the server before the recipe that shows it, so a new one is never unused yet. */
const UNUSED_AFTER_MS = 7 * 24 * 60 * 60 * 1_000;
/** R2 deletes at most this many objects per call. */
const DELETE_BATCH_SIZE = 1_000;

/** What `imageUrl` holds for picture `p`. */
const ADDRESS = `'${PICTURE_SCHEME}' || p.id`;

/**
 * Whether a household may see picture `p` in its own meals. Naming a picture gives no access to it:
 * its owner must be a member, or have been one while a meal there used it.
 */
const sharedWith = (householdId: string): string => `(
	EXISTS (SELECT 1 FROM household_memberships owner WHERE owner.household_id = ${householdId}
	 AND owner.workos_user_id = p.owner_user_id AND owner.status = 'active')
	OR EXISTS (SELECT 1 FROM household_pictures kept
	 WHERE kept.household_id = ${householdId} AND kept.picture_id = p.id))`;

const objectKey = (id: string): string => `pictures/${id}`;

export interface StoredPicture {
	readonly ownerUserId: string | null;
	readonly contentType: PictureType;
}

export const findPicture = async (
	database: D1Database,
	id: string
): Promise<StoredPicture | null> => {
	const row = await database
		.prepare('SELECT owner_user_id, content_type FROM pictures WHERE id = ?')
		.bind(id)
		.first<{ owner_user_id: string | null; content_type: PictureType }>();
	return row ? { ownerUserId: row.owner_user_id, contentType: row.content_type } : null;
};

/**
 * Which of `householdIds` show the picture: in a meal's own content, or in a version of a recipe a
 * meal there follows.
 */
export const householdsShowing = async (
	database: D1Database,
	id: string,
	householdIds: readonly string[]
): Promise<string[]> =>
	(
		await queryAll<{ household_id: string }>(
			database,
			`SELECT h.value AS household_id FROM json_each(?1) h JOIN pictures p ON p.id = ?2
			 WHERE ${sharedWith('h.value')} AND (
			  EXISTS (SELECT 1 FROM meals m WHERE m.image_url = ${ADDRESS}
			   AND m.household_id = h.value AND m.deleted_at IS NULL)
			  OR EXISTS (SELECT 1 FROM recipe_versions v JOIN meals m ON m.followed_recipe_id = v.recipe_id
			   WHERE v.recipe ->> '$.imageUrl' = ${ADDRESS}
			   AND v.owner_user_id = p.owner_user_id
			   AND m.household_id = h.value AND m.deleted_at IS NULL))`,
			JSON.stringify(householdIds),
			id
		)
	).map(({ household_id }) => household_id);

/** Stores a picture for its owner. The row goes first, so R2 never holds a picture nothing lists. */
export const storePicture = async (
	{ database, bucket }: { readonly database: D1Database; readonly bucket: R2Bucket },
	picture: {
		readonly id: string;
		readonly ownerUserId: string;
		readonly contentType: PictureType;
		readonly bytes: ArrayBuffer;
		readonly now: string;
	}
): Promise<'stored' | 'taken' | 'limit_reached'> => {
	const { id, ownerUserId, contentType, bytes, now } = picture;
	await database.batch([
		database
			.prepare('INSERT INTO users (workos_user_id) VALUES (?) ON CONFLICT DO NOTHING')
			.bind(ownerUserId),
		database
			.prepare(
				`INSERT INTO pictures (id, owner_user_id, content_type, bytes, created_at)
				 SELECT ?1, ?2, ?3, ?4, ?5
				 WHERE (SELECT COUNT(*) FROM pictures WHERE owner_user_id = ?2) < ?6
				 ON CONFLICT(id) DO NOTHING`
			)
			.bind(id, ownerUserId, contentType, bytes.byteLength, now, MAX_PICTURES_PER_PERSON)
	]);
	const stored = await findPicture(database, id);
	if (!stored) return 'limit_reached';
	if (stored.ownerUserId !== ownerUserId || stored.contentType !== contentType) return 'taken';
	await bucket.put(objectKey(id), bytes);
	return 'stored';
};

export const readPicture = (bucket: R2Bucket, id: string): Promise<R2ObjectBody | null> =>
	bucket.get(objectKey(id));

/**
 * Keeps the leavers' pictures for a household whose meals show them. Run it in the batch that ends
 * the memberships, after the meals that followed their recipes became copies (spec §4.3).
 */
export const keepLeaverPicturesStatement = (
	database: D1Database,
	householdId: string,
	leaverUserIds: readonly string[]
): D1PreparedStatement =>
	database
		.prepare(
			`INSERT INTO household_pictures (household_id, picture_id)
			 SELECT DISTINCT m.household_id, p.id FROM pictures p JOIN meals m ON m.image_url = ${ADDRESS}
			 WHERE p.owner_user_id IN (${JSON_IDS}) AND m.household_id = ?
			 ON CONFLICT DO NOTHING`
		)
		.bind(JSON.stringify(leaverUserIds), householdId);

/**
 * Deletes the pictures no recipe, recipe version, or meal uses any more. It looks at what is left
 * after the other purges, so it needs no hook in them. The bytes go before the row, so an
 * interrupted run finds the picture again.
 */
export const deleteUnusedPictures = async (
	{ database, bucket }: { readonly database: D1Database; readonly bucket: R2Bucket },
	now: string
): Promise<number> => {
	const addedBefore = new Date(Date.parse(now) - UNUSED_AFTER_MS).toISOString();
	let deleted = 0;
	for (;;) {
		const unused = (
			await queryAll<{ id: string }>(
				database,
				`SELECT p.id FROM pictures p WHERE p.created_at < ?
				 AND NOT EXISTS (SELECT 1 FROM recipes r
				  WHERE r.image_url = ${ADDRESS} AND r.owner_user_id = p.owner_user_id)
				 AND NOT EXISTS (SELECT 1 FROM recipe_versions v
				  WHERE v.recipe ->> '$.imageUrl' = ${ADDRESS}
				  AND v.owner_user_id = p.owner_user_id)
				 AND NOT EXISTS (SELECT 1 FROM meals m
				  WHERE m.image_url = ${ADDRESS} AND ${sharedWith('m.household_id')})
				 LIMIT ${DELETE_BATCH_SIZE}`,
				addedBefore
			)
		).map(({ id }) => id);
		if (unused.length === 0) return deleted;
		await bucket.delete(unused.map(objectKey));
		await database
			.prepare(`DELETE FROM pictures WHERE id IN (${JSON_IDS})`)
			.bind(JSON.stringify(unused))
			.run();
		deleted += unused.length;
	}
};
