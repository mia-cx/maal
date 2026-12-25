/**
 * Keeps the photos someone has seen on other websites, so they still show offline.
 *
 * A website that allows cross-origin reads gives a photo that counts for its own size. Any other one
 * gives an opaque response, and browsers count far more for those to hide their size: Chromium
 * counted 8.9 MB for a 300 KB photo. So the service worker asks for a readable copy first, and an
 * opaque one takes a large part of the budget. A full cache drops its oldest photos.
 */
export const PHOTO_CACHE = 'maal-photos';

const MEGABYTE = 1_000_000;
const MAX_CACHE_BYTES = 250 * MEGABYTE;
/** Recipes and meals share the browser's quota with these photos and need it more. */
const MAX_QUOTA_SHARE = 0.05;
const OPAQUE_BYTES = 10 * MEGABYTE;
const SIZE_HEADER = 'x-maal-bytes';
const STORED_AT_HEADER = 'x-maal-stored-at';
/** A website can change a photo. An older copy still shows at once, and is fetched again after. */
const REFRESH_AFTER_MS = 24 * 60 * 60 * 1_000;

const countedBytes = (response: Response): number =>
	response.type === 'opaque' ? OPAQUE_BYTES : Number(response.headers.get(SIZE_HEADER) ?? 0);

const trimToBudget = async (cache: Cache): Promise<void> => {
	const { quota } = await navigator.storage.estimate();
	let left = Math.min(MAX_CACHE_BYTES, (quota ?? Number.POSITIVE_INFINITY) * MAX_QUOTA_SHARE);
	// Keys come in the order they were added.
	for (const request of (await cache.keys()).toReversed()) {
		const response = await cache.match(request);
		left -= response ? countedBytes(response) : 0;
		if (left < 0) await cache.delete(request);
	}
};

/** One write at a time, so photos that arrive together do not each count a half-filled cache. */
let writes: Promise<void> = Promise.resolve();

const keep = (url: string, response: Response): Promise<void> =>
	(writes = writes.then(async () => {
		try {
			const cache = await caches.open(PHOTO_CACHE);
			if (response.type === 'opaque') {
				await cache.put(url, response);
			} else {
				const photo = await response.blob();
				const headers = {
					'content-type': photo.type,
					[SIZE_HEADER]: String(photo.size),
					[STORED_AT_HEADER]: String(Date.now())
				};
				await cache.put(url, new Response(photo, { headers }));
			}
			await trimToBudget(cache);
		} catch {
			// The device is full. Photos can be loaded again, so they make room for recipes.
			await caches.delete(PHOTO_CACHE);
		}
	}));

/** The photo as a response this worker can read, or null when the website does not give one. */
const readablePhoto = async (url: string, cache?: RequestCache): Promise<Response | null> => {
	try {
		const response = await fetch(url, { mode: 'cors', credentials: 'omit', cache });
		const isPhoto = response.ok && response.headers.get('content-type')?.startsWith('image/');
		return isPhoto ? response : null;
	} catch {
		return null;
	}
};

/** Replaces a stored photo with what its website shows now. The old one stays when that fails. */
const refresh = async (url: string): Promise<void> => {
	// The browser keeps photos too, so it has to ask whether its own copy is still the latest.
	const photo = await readablePhoto(url, 'no-cache');
	if (photo) await keep(url, photo);
};

/** Answers a page's request for a photo on another website. `waitUntil` covers storing it. */
export const answerPhoto = async (
	request: Request,
	waitUntil: (work: Promise<unknown>) => void
): Promise<Response> => {
	const stored = await caches.match(request.url, { cacheName: PHOTO_CACHE });
	if (stored && stored.type !== 'opaque') {
		const age = Date.now() - Number(stored.headers.get(STORED_AT_HEADER));
		if (age > REFRESH_AFTER_MS) waitUntil(refresh(request.url));
		return stored;
	}
	// An opaque copy means the website refused a readable one before.
	const readable = stored ? null : await readablePhoto(request.url);
	if (readable) {
		waitUntil(keep(request.url, readable.clone()));
		return readable;
	}
	try {
		const response = await fetch(request);
		// An opaque response hides errors, so a stored copy only stands in while offline, and a later
		// response never replaces it: that one could be an error page.
		if (!stored && response.type === 'opaque') waitUntil(keep(request.url, response.clone()));
		return response;
	} catch {
		return stored ?? Response.error();
	}
};
