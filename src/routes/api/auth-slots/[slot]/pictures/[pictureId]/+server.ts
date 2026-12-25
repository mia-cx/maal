import type { RequestEvent, RequestHandler } from './$types';

import { getPicture, putPicture, type PictureRequest } from '$lib/server/pictures/http.js';
import { authenticateSyncSlot } from '$lib/server/sync/auth.js';
import { ServerSyncUnavailable } from '$lib/server/sync/errors.js';
import { syncErrorResponse } from '$lib/server/sync/http.js';

const answer = async (
	event: RequestEvent,
	handler: (input: PictureRequest) => Promise<Response>
): Promise<Response> => {
	try {
		const actor = await authenticateSyncSlot(event);
		const environment = event.platform?.env;
		if (!environment?.DB || !environment.IMAGES) {
			throw new ServerSyncUnavailable({
				code: 'pictures_unavailable',
				message: 'Picture storage is unavailable.'
			});
		}
		return await handler({
			database: environment.DB,
			bucket: environment.IMAGES,
			actor,
			id: event.params.pictureId,
			now: new Date().toISOString()
		});
	} catch (cause) {
		return syncErrorResponse(cause);
	}
};

export const GET: RequestHandler = (event) => answer(event, getPicture);

export const PUT: RequestHandler = (event) =>
	answer(event, (input) => putPicture(input, event.request));
