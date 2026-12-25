import { liveQuery } from 'dexie';

import type { MaalDatabase } from '$lib/client/local/database.js';
import { resolveLocalUserSyncCapability } from '$lib/client/sync/capability.js';
import { resolveLocalHouseholdSyncCapability } from '$lib/client/sync/household-capability.js';
import type { UtcInstant } from '$lib/domain/contracts/primitives.js';
import { MAX_PICTURE_BYTES, pictureType } from '$lib/domain/pictures.js';

import { picturesInUse } from './store.js';

const FIRST_RETRY_MS = 30_000;
const LONGEST_RETRY_MS = 60 * 60 * 1_000;

interface PictureTransfers {
	readonly uploads: readonly { readonly id: string; readonly authSlotId: string }[];
	readonly downloads: readonly string[];
	/** The signed-in people here who can read pictures from the server. */
	readonly authSlotIds: readonly string[];
}

/** What this device still has to send and fetch. Empty without a subscription. */
const planTransfers = async (database: MaalDatabase): Promise<PictureTransfers> => {
	const slots = (await database.authSlots.toArray()).filter(
		({ sessionState }) => sessionState === 'authenticated'
	);
	const access = await Promise.all(
		slots.map(async ({ authSlotId, workosUserId }) => {
			const own = await resolveLocalUserSyncCapability(database, workosUserId);
			const memberships = await database.memberships
				.where('[workosUserId+status]')
				.equals([workosUserId, 'active'])
				.toArray();
			const households = await Promise.all(
				memberships.map(({ householdId }) =>
					resolveLocalHouseholdSyncCapability(database, workosUserId, householdId)
				)
			);
			return {
				authSlotId,
				workosUserId,
				canUpload: own.enabled,
				canRead: own.enabled || households.some(({ enabled }) => enabled)
			};
		})
	);
	const authSlotIds = access.filter(({ canRead }) => canRead).map(({ authSlotId }) => authSlotId);
	if (authSlotIds.length === 0) return { uploads: [], downloads: [], authSlotIds };

	const [used, stored] = await Promise.all([
		picturesInUse(database),
		database.pictures.toCollection().primaryKeys()
	]);
	const uploads = await Promise.all(
		access
			.filter(({ canUpload }) => canUpload)
			.map(async ({ authSlotId, workosUserId }) =>
				(await database.pictures.where('uploadUserId').equals(workosUserId).primaryKeys())
					.filter((id) => used.has(id))
					.map((id) => ({ id, authSlotId }))
			)
	);
	const here = new Set(stored);
	return {
		uploads: uploads.flat(),
		// IDs start with the time of the upload, so the newest pictures come first.
		downloads: [...used].filter((id) => !here.has(id)).toSorted((a, b) => b.localeCompare(a)),
		authSlotIds
	};
};

const pictureUrl = (authSlotId: string, id: string): string =>
	`/api/auth-slots/${encodeURIComponent(authSlotId)}/pictures/${id}`;

/** Sends one picture. False means to try again later. */
const upload = async (
	database: MaalDatabase,
	fetcher: typeof fetch,
	{ id, authSlotId }: PictureTransfers['uploads'][number]
): Promise<boolean> => {
	const picture = await database.pictures.get(id);
	if (!picture?.uploadUserId) return true;
	const response = await fetcher(pictureUrl(authSlotId, id), {
		method: 'PUT',
		headers: { 'content-type': picture.blob.type },
		body: picture.blob
	});
	// A conflict means the picture is not this person's to send, which no later try changes.
	if (!response.ok && response.status !== 409) return false;
	await database.pictures.update(id, { uploadUserId: undefined });
	return true;
};

/** Fetches one picture through the first person here who can see it. False means to try again later. */
const download = async (
	database: MaalDatabase,
	fetcher: typeof fetch,
	id: string,
	authSlotIds: readonly string[]
): Promise<boolean> => {
	if (await database.pictures.get(id)) return true;
	for (const authSlotId of authSlotIds) {
		const response = await fetcher(pictureUrl(authSlotId, id));
		if (!response.ok) continue;
		const bytes = await response.arrayBuffer();
		const type = pictureType(new Uint8Array(bytes));
		if (type === null || bytes.byteLength > MAX_PICTURE_BYTES) return false;
		await database.pictures.put({
			id,
			blob: new Blob([bytes], { type }),
			createdAt: new Date().toISOString() as UtcInstant
		});
		return true;
	}
	return false;
};

/**
 * Runs in one tab at a time. The others wait for their turn, because the tab in front can close or
 * fail before it is done. What it did finish is skipped then.
 */
const inOneTab = async (signal: AbortSignal, run: () => Promise<void>): Promise<void> => {
	if (!navigator.locks) return run();
	await navigator.locks.request('maal-pictures', { signal }, run).catch((error: unknown) => {
		if (!signal.aborted) throw error;
	});
};

/**
 * Keeps this device's pictures and the server's in step while someone here has a subscription: it
 * sends pictures added here, and fetches the ones that synced recipes and meals show. Without a
 * subscription it makes no request. It wakes on local changes, never on a poll.
 */
export const startPictureSync = (
	database: MaalDatabase,
	fetcher: typeof fetch = globalThis.fetch.bind(globalThis)
): (() => void) => {
	const failures = new Map<string, { delay: number; retryAt: number }>();
	let transfers: PictureTransfers = { uploads: [], downloads: [], authSlotIds: [] };
	let running = false;
	let changed = false;
	let stopped = false;
	const stopping = new AbortController();
	let timer: ReturnType<typeof setTimeout> | undefined;

	const attempt = async (id: string, transfer: () => Promise<boolean>): Promise<void> => {
		const failure = failures.get(id);
		const offline = navigator.onLine === false;
		if (stopped || offline || (failure && failure.retryAt > Date.now())) return;
		if (await transfer().catch(() => false)) {
			failures.delete(id);
			return;
		}
		const delay = Math.min(LONGEST_RETRY_MS, failure ? failure.delay * 2 : FIRST_RETRY_MS);
		failures.set(id, { delay, retryAt: Date.now() + delay });
	};

	const scheduleRetry = (): void => {
		clearTimeout(timer);
		const wanted = new Set([...transfers.uploads.map(({ id }) => id), ...transfers.downloads]);
		for (const id of failures.keys()) if (!wanted.has(id)) failures.delete(id);
		if (stopped || failures.size === 0) return;
		const next = Math.min(...[...failures.values()].map(({ retryAt }) => retryAt));
		timer = setTimeout(() => void run(), Math.max(1_000, next - Date.now()));
	};

	const run = async (): Promise<void> => {
		changed = true;
		if (running) return;
		running = true;
		try {
			while (changed && !stopped) {
				changed = false;
				if (transfers.uploads.length + transfers.downloads.length === 0) continue;
				await inOneTab(stopping.signal, async () => {
					// Read after the wait, which can take as long as another tab's transfers.
					const { uploads, downloads, authSlotIds } = transfers;
					for (const item of uploads) {
						await attempt(item.id, () => upload(database, fetcher, item));
					}
					for (const id of downloads) {
						await attempt(id, () => download(database, fetcher, id, authSlotIds));
					}
				});
			}
		} finally {
			running = false;
			scheduleRetry();
		}
	};

	const subscription = liveQuery(() => planTransfers(database)).subscribe({
		next: (next) => {
			transfers = next;
			void run();
		},
		error: () => console.error(JSON.stringify({ event: 'picture_sync_failed' }))
	});
	const online = () => {
		failures.clear();
		void run();
	};
	globalThis.addEventListener?.('online', online);

	return () => {
		stopped = true;
		stopping.abort();
		clearTimeout(timer);
		subscription.unsubscribe();
		globalThis.removeEventListener?.('online', online);
	};
};
