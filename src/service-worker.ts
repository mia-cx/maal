/// <reference lib="webworker" />

import { version } from '$app/env';
import { assets, immutable, prerendered } from '$app/manifest';

import { untranslatedAddress } from '$lib/language.js';
import { isServiceWorkerCommand } from '$lib/pwa/messages.js';
import { answerPhoto } from '$lib/pwa/photo-cache.js';

const worker = self as unknown as ServiceWorkerGlobalScope;
const SHELL_CACHE = `maal-shell-${version}`;
const ASSET_CACHE = `maal-assets-${version}`;
const OWNED_CACHE_PREFIXES = ['maal-shell-', 'maal-assets-'] as const;
const SHELL_URL = '/plan';
/** SvelteKit lists its files without the slash that an address starts with. */
const addresses = (files: ReadonlyArray<{ path: string }>) => files.map(({ path }) => `/${path}`);
const immutableAssets = new Set(addresses(immutable));
/** Unhashed precached files (manifest, icons, prerendered pages): network-first, cache when offline. */
const shellFiles = new Set([...addresses(assets), ...addresses(prerendered)]);
// Keep the English originals offline. Translations enter the same cache on first use.
const installAssets = [...new Set([...immutableAssets, ...shellFiles])].filter(
	(path) => !path.startsWith('/_app/immutable/legal/')
);
/**
 * Marks this build as a critical update: open tabs drain local commits and reload without a prompt.
 * Set `VITE_MAAL_CRITICAL_UPDATE=true` in the environment of the `pnpm build` that ships the fix.
 * Vite inlines it into this worker only, and the flag describes the release being installed.
 */
const critical = import.meta.env.VITE_MAAL_CRITICAL_UPDATE === 'true';
const excludedPath =
	/^\/(?:api\/(?:auth|auth-slots|billing|households\/[^/]+\/invites|sync|recipes\/import|mcp)|mcp|authorize|invite)(?:\/|$)/;

const absoluteRequest = (path: string): Request =>
	new Request(new URL(path, worker.location.origin), { credentials: 'same-origin' });

/** Never writes to the cache: the precache only changes when a new worker installs. */
const networkFirst = async (
	request: Request,
	cacheName: string,
	fallbackPath: string
): Promise<Response> => {
	try {
		return await fetch(request);
	} catch {
		const cached = await (await caches.open(cacheName)).match(fallbackPath);
		return cached ?? Response.error();
	}
};

worker.addEventListener('install', (event) => {
	event.waitUntil(
		(async () => {
			const replacesActiveWorker = worker.registration.active !== null;
			const [assetCache, shellCache] = await Promise.all([
				caches.open(ASSET_CACHE),
				caches.open(SHELL_CACHE)
			]);
			await Promise.all([
				assetCache.addAll(installAssets.map(absoluteRequest)),
				shellCache.add(absoluteRequest(SHELL_URL))
			]);
			if (replacesActiveWorker) {
				const clients = await worker.clients.matchAll({
					type: 'window',
					includeUncontrolled: true
				});
				for (const client of clients) {
					client.postMessage({ type: 'UPDATE_WAITING', version, critical });
				}
			}
		})()
	);
});

worker.addEventListener('activate', (event) => {
	event.waitUntil(
		(async () => {
			const names = await caches.keys();
			await Promise.all(
				names
					.filter(
						(name) =>
							OWNED_CACHE_PREFIXES.some((prefix) => name.startsWith(prefix)) &&
							name !== SHELL_CACHE &&
							name !== ASSET_CACHE
					)
					.map((name) => caches.delete(name))
			);
			await worker.clients.claim();
			const clients = await worker.clients.matchAll({ type: 'window' });
			for (const client of clients) client.postMessage({ type: 'SHELL_READY', version });
		})()
	);
});

worker.addEventListener('message', (event) => {
	if (!isServiceWorkerCommand(event.data)) return;
	if (event.data.type === 'GET_VERSION') {
		(event.source as Client | null)?.postMessage({ type: 'UPDATE_WAITING', version, critical });
		return;
	}
	if (event.data.version === version) event.waitUntil(worker.skipWaiting());
});

worker.addEventListener('fetch', (event) => {
	const request = event.request;
	if (request.method !== 'GET') return;
	const url = new URL(request.url);
	const elsewhere = url.origin !== worker.location.origin;
	if (elsewhere && request.destination === 'image' && /^https?:$/.test(url.protocol)) {
		event.respondWith(answerPhoto(request, (work) => event.waitUntil(work)));
		return;
	}
	if (elsewhere || excludedPath.test(url.pathname)) return;

	if (immutableAssets.has(url.pathname)) {
		event.respondWith(
			caches.open(ASSET_CACHE).then(async (cache) => {
				const cached = await cache.match(request);
				if (cached) return cached;
				const response = await fetch(request);
				if (response.ok) await cache.put(request, response.clone());
				return response;
			})
		);
		return;
	}

	if (request.mode === 'navigate') {
		// The stored page only finds its scripts at an address without a language, like the server's.
		const untranslated = untranslatedAddress(url);
		event.respondWith(
			untranslated
				? fetch(request).catch(() => Response.redirect(untranslated.href, 307))
				: networkFirst(request, SHELL_CACHE, SHELL_URL)
		);
		return;
	}

	if (shellFiles.has(url.pathname)) {
		event.respondWith(networkFirst(request, ASSET_CACHE, url.pathname));
	}
});
