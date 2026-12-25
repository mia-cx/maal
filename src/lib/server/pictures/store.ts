import {
	MAX_PICTURES_PER_PERSON,
	PICTURE_SCHEME,
	isPictureOf,
	uploadedPictureId,
	type PictureType
} from '$lib/domain/pictures.js';
import { JSON_IDS, queryAll } from '$lib/server/sync/d1-snapshot.js';

/** A picture can reach the server before the recipe that shows it, so a new one is never unused yet. */
const UNUSED_AFTER_MS = 7 * 24 * 60 * 60 * 1_000;
/** R2 deletes at most this many objects per call. */
const DELETE_BATCH_SIZE = 1_000;

/** What `imageUrl` holds for picture `p`. */
const ADDRESS = `'${PICTURE_SCHEME}' || p.id`;

/**
 * Whether the picture was shared with a household for its own meals. A meal that names a picture
 * gives no access to it by itself. Only true shares are left once a picture is uploaded.
 */
const sharedWith = (householdId: string, pictureId: string): string =>
	`EXISTS (SELECT 1 FROM household_pictures shared
	 WHERE shared.household_id = ${householdId} AND shared.picture_id = ${pictureId})`;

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
 * Which of `householdIds` show the picture: in a meal's own content, once it was shared for that, or
 * in a version of a member's recipe that a meal there follows.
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
			 WHERE (${sharedWith('h.value', 'p.id')} AND EXISTS (SELECT 1 FROM meals m
			   WHERE m.image_url = ${ADDRESS} AND m.household_id = h.value AND m.deleted_at IS NULL))
			  OR EXISTS (SELECT 1 FROM recipe_versions v
			   JOIN meals m ON m.followed_recipe_id = v.recipe_id
			   JOIN household_memberships owner ON owner.household_id = m.household_id
			    AND owner.workos_user_id = v.owner_user_id AND owner.status = 'active'
			   WHERE v.recipe ->> '$.imageUrl' = ${ADDRESS} AND v.owner_user_id = p.owner_user_id
			   AND m.household_id = h.value AND m.deleted_at IS NULL)`,
			JSON.stringify(householdIds),
			id
		)
	).map(({ household_id }) => household_id);

/**
 * Stores a picture for its owner. The row goes first, so R2 never holds a picture nothing lists, and
 * sending a picture again renews it, so the nightly job leaves it alone until its bytes are in R2.
 * The ID proves who the owner is and which bytes belong to it, so nobody can take or change one.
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
): Promise<'stored' | 'not_yours' | 'limit_reached' | 'being_deleted'> => {
	const { id, ownerUserId, contentType, bytes, now } = picture;
	if (!(await isPictureOf(id, ownerUserId, bytes))) return 'not_yours';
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
			.bind(id, ownerUserId, now, MAX_PICTURES_PER_PERSON),
		// Someone else can have named the picture in a meal before it was here.
		database
			.prepare(
				`DELETE FROM household_pictures WHERE picture_id = ?1 AND owner_user_id IS NOT ?2
				 AND EXISTS (SELECT 1 FROM pictures WHERE id = ?1 AND owner_user_id = ?2)`
			)
			.bind(id, ownerUserId)
	]);
	const row = await readRow(database, id);
	if (!row) return 'limit_reached';
	// The owner is gone from the row once their account is deleted.
	if (row.owner_user_id !== ownerUserId) return 'not_yours';
	if (row.deleting_since !== null) return 'being_deleted';
	if (!(await bucket.head(objectKey(id)))) {
		await bucket.put(objectKey(id), bytes, { httpMetadata: { contentType } });
	}
	return 'stored';
};

export const readPicture = (bucket: R2Bucket, id: string): Promise<R2ObjectBody | null> =>
	bucket.get(objectKey(id));

/**
 * Leaves out a share by someone who is not the picture's owner. Before the upload nobody can tell, so
 * `storePicture` removes the false ones then.
 */
const OWNER_AGREES = `NOT EXISTS (SELECT 1 FROM pictures p
	WHERE p.id = shares.picture_id AND p.owner_user_id IS NOT shares.owner_user_id)`;

/**
 * Shares the picture of a meal's own content with its household. That takes the picture's owner: they
 * write the meal, or a meal there already follows their recipe with that picture. Run it before the
 * meal is written, in the same batch, because that meal may be the one that follows the recipe.
 */
export const shareMealPictureStatements = (
	database: D1Database,
	input: {
		readonly householdId: string;
		readonly actorUserId: string;
		readonly imageUrl: unknown;
	}
): D1PreparedStatement[] => {
	const id = uploadedPictureId(input.imageUrl);
	if (!id) return [];
	return [
		database
			.prepare(
				`INSERT INTO household_pictures (household_id, picture_id, owner_user_id)
				 SELECT ?1, picture_id, owner_user_id FROM (
				  SELECT ?2 AS picture_id, ?3 AS owner_user_id
				  UNION SELECT ?2, v.owner_user_id FROM recipe_versions v
				   JOIN meals m ON m.followed_recipe_id = v.recipe_id
				   WHERE v.recipe ->> '$.imageUrl' = '${PICTURE_SCHEME}' || ?2
				   AND m.household_id = ?1 AND m.deleted_at IS NULL
				 ) shares WHERE ${OWNER_AGREES}
				 ON CONFLICT DO NOTHING`
			)
			.bind(input.householdId, id, input.actorUserId)
	];
};

/**
 * Shares the pictures of the leavers' recipes that the household's meals follow, because those meals
 * become copies (spec §4.3). Run it before that, in the batch that ends the memberships.
 */
export const shareLeaverPicturesStatement = (
	database: D1Database,
	householdId: string,
	leaverUserIds: readonly string[]
): D1PreparedStatement =>
	database
		.prepare(
			`INSERT INTO household_pictures (household_id, picture_id, owner_user_id)
			 SELECT household_id, picture_id, owner_user_id FROM (
			  SELECT DISTINCT m.household_id, v.owner_user_id,
			   substr(v.recipe ->> '$.imageUrl', ${PICTURE_SCHEME.length + 1}) AS picture_id
			  FROM meals m JOIN recipe_versions v ON v.recipe_id = m.followed_recipe_id
			  WHERE m.household_id = ? AND m.deleted_at IS NULL AND v.owner_user_id IN (${JSON_IDS})
			  AND v.recipe ->> '$.imageUrl' LIKE '${PICTURE_SCHEME}%'
			 ) shares WHERE ${OWNER_AGREES}
			 ON CONFLICT DO NOTHING`
		)
		.bind(householdId, JSON.stringify(leaverUserIds));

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
	await database.batch([
		database.prepare(
			`DELETE FROM household_pictures WHERE NOT EXISTS (SELECT 1 FROM meals m
			 WHERE m.image_url = '${PICTURE_SCHEME}' || household_pictures.picture_id
			 AND m.household_id = household_pictures.household_id)`
		),
		database
			.prepare(
				`UPDATE pictures AS p SET deleting_since = ? WHERE p.uploaded_at < ?
				 AND p.deleting_since IS NULL
				 AND NOT EXISTS (SELECT 1 FROM recipes r
				  WHERE r.image_url = ${ADDRESS} AND r.owner_user_id = p.owner_user_id)
				 AND NOT EXISTS (SELECT 1 FROM recipe_versions v
				  WHERE v.recipe ->> '$.imageUrl' = ${ADDRESS}
				  AND v.owner_user_id = p.owner_user_id)
				 AND NOT EXISTS (SELECT 1 FROM household_pictures WHERE picture_id = p.id)`
			)
			.bind(now, uploadedBefore)
	]);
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
