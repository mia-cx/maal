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

interface PictureRow {
	readonly owner_user_id: string | null;
	readonly deleting_since: string | null;
}

const readRow = (database: D1Database, id: string): Promise<PictureRow | null> =>
	database
		.prepare('SELECT owner_user_id, deleting_since FROM pictures WHERE id = ?')
		.bind(id)
		.first<PictureRow>();

/** Who a picture is from, which is null once their account is gone. Undefined without a picture. */
export const pictureOwner = async (
	database: D1Database,
	id: string
): Promise<string | null | undefined> => {
	const row = await readRow(database, id);
	return row?.deleting_since === null ? row.owner_user_id : undefined;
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

/**
 * Stores a picture for its owner. The row goes first, so R2 never holds a picture nothing lists, and
 * sending a picture again renews it, so the nightly job leaves it alone until its bytes are in R2.
 * The first file stays: whoever sees a picture in a meal never sees it change.
 */
export const storePicture = async (
	{ database, bucket }: { readonly database: D1Database; readonly bucket: R2Bucket },
	picture: {
		readonly id: string;
		readonly ownerUserId: string;
		readonly contentType: PictureType;
		readonly bytes: ArrayBuffer;
		readonly now: string;
	}
): Promise<'stored' | 'taken' | 'limit_reached' | 'being_deleted'> => {
	const { id, ownerUserId, contentType, bytes, now } = picture;
	await database.batch([
		database
			.prepare('INSERT INTO users (workos_user_id) VALUES (?) ON CONFLICT DO NOTHING')
			.bind(ownerUserId),
		database
			.prepare(
				`INSERT INTO pictures (id, owner_user_id, uploaded_at) SELECT ?1, ?2, ?3
				 WHERE EXISTS (SELECT 1 FROM pictures WHERE id = ?1)
				  OR (SELECT COUNT(*) FROM pictures WHERE owner_user_id = ?2) < ?4
				 ON CONFLICT(id) DO UPDATE SET uploaded_at = excluded.uploaded_at
				  WHERE owner_user_id = excluded.owner_user_id AND deleting_since IS NULL`
			)
			.bind(id, ownerUserId, now, MAX_PICTURES_PER_PERSON)
	]);
	const row = await readRow(database, id);
	if (!row) return 'limit_reached';
	if (row.owner_user_id !== ownerUserId) return 'taken';
	if (row.deleting_since !== null) return 'being_deleted';
	if (!(await bucket.head(objectKey(id)))) {
		await bucket.put(objectKey(id), bytes, { httpMetadata: { contentType } });
	}
	return 'stored';
};

export const readPicture = (bucket: R2Bucket, id: string): Promise<R2ObjectBody | null> =>
	bucket.get(objectKey(id));

/**
 * Keeps the leavers' pictures for a household whose meals show them. Run it in the batch that ends
 * the memberships, after the meals that followed their recipes became copies (spec §4.3).
 */
export const keepLeaverPicturesStatements = (
	database: D1Database,
	input: {
		readonly householdId: string;
		readonly leaverUserIds: readonly string[];
		readonly now: string;
	}
): D1PreparedStatement[] => {
	const leavers = JSON.stringify(input.leaverUserIds);
	return [
		// A leaver's device may still have to send a picture. Its row reserves the ID for them, and only
		// a recipe of their own counts, because a meal can name anyone's picture.
		database
			.prepare(
				`INSERT INTO pictures (id, owner_user_id, uploaded_at)
				 SELECT DISTINCT substr(m.image_url, ${PICTURE_SCHEME.length + 1}), v.owner_user_id, ?
				 FROM meals m JOIN recipe_versions v ON v.recipe ->> '$.imageUrl' = m.image_url
				 WHERE v.owner_user_id IN (${JSON_IDS}) AND m.household_id = ?
				  AND m.image_url LIKE '${PICTURE_SCHEME}%'
				 ON CONFLICT DO NOTHING`
			)
			.bind(input.now, leavers, input.householdId),
		database
			.prepare(
				`INSERT INTO household_pictures (household_id, picture_id)
				 SELECT DISTINCT m.household_id, p.id FROM pictures p JOIN meals m ON m.image_url = ${ADDRESS}
				 WHERE p.owner_user_id IN (${JSON_IDS}) AND m.household_id = ?
				 ON CONFLICT DO NOTHING`
			)
			.bind(leavers, input.householdId)
	];
};

/**
 * Deletes the pictures no recipe, recipe version, or meal uses any more. It looks at what is left
 * after the other purges, so it needs no hook in them. One statement finds and marks them, so a use
 * that commits meanwhile either keeps its picture or comes too late, and an upload waits until the
 * row is gone. An interrupted run finds its marked pictures again.
 */
export const deleteUnusedPictures = async (
	{ database, bucket }: { readonly database: D1Database; readonly bucket: R2Bucket },
	now: string
): Promise<number> => {
	const uploadedBefore = new Date(Date.parse(now) - UNUSED_AFTER_MS).toISOString();
	await database
		.prepare(
			`UPDATE pictures AS p SET deleting_since = ? WHERE p.uploaded_at < ?
			 AND p.deleting_since IS NULL
			 AND NOT EXISTS (SELECT 1 FROM recipes r
			  WHERE r.image_url = ${ADDRESS} AND r.owner_user_id = p.owner_user_id)
			 AND NOT EXISTS (SELECT 1 FROM recipe_versions v
			  WHERE v.recipe ->> '$.imageUrl' = ${ADDRESS}
			  AND v.owner_user_id = p.owner_user_id)
			 AND NOT EXISTS (SELECT 1 FROM meals m
			  WHERE m.image_url = ${ADDRESS} AND ${sharedWith('m.household_id')})`
		)
		.bind(now, uploadedBefore)
		.run();
	let deleted = 0;
	for (;;) {
		const marked = (
			await queryAll<{ id: string }>(
				database,
				`SELECT id FROM pictures WHERE deleting_since IS NOT NULL LIMIT ${DELETE_BATCH_SIZE}`
			)
		).map(({ id }) => id);
		if (marked.length === 0) return deleted;
		await bucket.delete(marked.map(objectKey));
		await database
			.prepare(`DELETE FROM pictures WHERE id IN (${JSON_IDS})`)
			.bind(JSON.stringify(marked))
			.run();
		deleted += marked.length;
	}
};
