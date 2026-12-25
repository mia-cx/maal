import { MAX_PICTURE_BYTES, isPictureId, pictureType } from '$lib/domain/pictures.js';
import type { AuthenticatedSyncSlot } from '$lib/server/sync/auth.js';
import {
	d1HouseholdSyncCapabilityAuthorizer,
	d1UserSyncCapabilityAuthorizer
} from '$lib/server/sync/capability.js';

import { householdsShowing, pictureOwner, readPicture, storePicture } from './store.js';

export interface PictureRequest {
	readonly database: D1Database;
	readonly bucket: R2Bucket;
	readonly actor: AuthenticatedSyncSlot;
	readonly id: string;
	readonly now: string;
}

const refuse = (status: number, error: string): Response => Response.json({ error }, { status });

/** The same answer for a picture that does not exist and one the person may not see. */
const notFound = (): Response => refuse(404, 'picture_not_found');

/**
 * Takes an upload from someone with the plan. The device already made it smaller, so anything
 * larger, anything that is not an image, and an image that still has metadata is refused.
 */
export const putPicture = async (input: PictureRequest, request: Request): Promise<Response> => {
	const { database, actor, id, now } = input;
	await d1UserSyncCapabilityAuthorizer.authorize({
		database,
		workosUserId: actor.workosUserId,
		activeWorkOSMemberships: actor.activeMemberships,
		permission: 'recipes:write',
		now
	});
	if (!isPictureId(id)) return refuse(400, 'picture_id_invalid');
	const length = Number(request.headers.get('content-length') ?? Number.NaN);
	if (!(length <= MAX_PICTURE_BYTES)) return refuse(413, 'picture_too_large');
	const bytes = await request.arrayBuffer();
	if (bytes.byteLength > MAX_PICTURE_BYTES) return refuse(413, 'picture_too_large');
	const contentType = pictureType(new Uint8Array(bytes));
	if (!contentType) return refuse(415, 'picture_type_unsupported');
	const result = await storePicture(input, {
		id,
		ownerUserId: actor.workosUserId,
		contentType,
		bytes,
		now
	});
	if (result === 'limit_reached') return refuse(429, 'picture_limit_reached');
	// The device sends it again once the nightly job is done with the old file.
	if (result === 'being_deleted') return refuse(503, 'picture_being_deleted');
	return result === 'taken' ? refuse(409, 'picture_taken') : new Response(null, { status: 204 });
};

/** Whether one of the person's households has the plan, lets them see meals, and shows the picture. */
const showsInHousehold = async ({ database, actor, id, now }: PictureRequest): Promise<boolean> => {
	for (const householdId of await householdsShowing(database, id, actor.activeOrganizationIds)) {
		try {
			await d1HouseholdSyncCapabilityAuthorizer.authorize({
				database,
				workosUserId: actor.workosUserId,
				householdId,
				activeWorkOSMemberships: actor.activeMemberships,
				permission: 'meals:read',
				now
			});
			return true;
		} catch (cause) {
			const tag = cause && typeof cause === 'object' && '_tag' in cause ? cause._tag : null;
			if (tag !== 'SyncCapabilityDenied' && tag !== 'SyncPermissionDenied') throw cause;
		}
	}
	return false;
};

/** Sends a picture to its owner, or to a member of a household that shows it. */
export const getPicture = async (input: PictureRequest): Promise<Response> => {
	const { database, bucket, actor, id, now } = input;
	const owner = isPictureId(id) ? await pictureOwner(database, id) : undefined;
	if (owner === undefined) return notFound();
	if (owner === actor.workosUserId) {
		await d1UserSyncCapabilityAuthorizer.authorize({
			database,
			workosUserId: actor.workosUserId,
			activeWorkOSMemberships: actor.activeMemberships,
			permission: 'recipes:read',
			now
		});
	} else if (!(await showsInHousehold(input))) {
		return notFound();
	}
	const object = await readPicture(bucket, id);
	const contentType = object?.httpMetadata?.contentType;
	if (!object || !contentType) return notFound();
	return new Response(object.body, {
		headers: {
			'content-type': contentType,
			'content-length': String(object.size),
			// The device keeps its own copy, and access can end at any time.
			'cache-control': 'private, no-store',
			'content-security-policy': "default-src 'none'",
			'x-content-type-options': 'nosniff'
		}
	});
};
