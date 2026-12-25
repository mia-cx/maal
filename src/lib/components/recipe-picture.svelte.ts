import { untrack } from 'svelte';
import { SvelteMap } from 'svelte/reactivity';

import { uploadedPictureId } from '$lib/domain/pictures';
import { recipeImageSrc } from '$lib/menu/recipe-image';

/** Long enough for the next page to show the same picture without loading it again. */
const KEEP_UNUSED_MS = 10_000;

interface ShownUpload {
	/** Its browser address, which keeps the whole file in memory until it is revoked. */
	readonly src: string;
	users: number;
}

/** The uploads on screen by picture ID, shared by everything that shows the same one. */
const uploads = new SvelteMap<string, ShownUpload>();

/** Keeps an upload's address valid until the returned function is called. */
const hold = (id: string, upload: ShownUpload): (() => void) => {
	upload.users += 1;
	return () => {
		upload.users -= 1;
		setTimeout(() => {
			if (upload.users > 0 || uploads.get(id) !== upload) return;
			uploads.delete(id);
			URL.revokeObjectURL(upload.src);
		}, KEEP_UNUSED_MS);
	};
};

/**
 * The picture of a recipe or meal, ready for an `<img>`. `src` is empty without a picture, while an
 * upload is not on this device yet, and after `fail`, so the caller shows its design without one.
 */
export const createRecipePicture = (image: () => string | null | undefined) => {
	const id = $derived(uploadedPictureId(image()));
	let failedSrc = $state<string>();
	const src = $derived(id ? uploads.get(id)?.src : recipeImageSrc(image()));

	$effect(() => {
		const wanted = id;
		if (!wanted) return;
		const shown = untrack(() => uploads.get(wanted));
		if (shown) return hold(wanted, shown);
		let release: (() => void) | undefined;
		let stop: (() => void) | undefined;
		let stopped = false;
		// Loaded on demand, because the homepage shows plates and has no local database.
		void Promise.all([import('dexie'), import('$lib/client/local/browser')]).then(
			async ([{ liveQuery }, { getBrowserDatabase }]) => {
				const database = await getBrowserDatabase();
				if (stopped) return;
				const subscription = liveQuery(() => database.pictures.get(wanted)).subscribe((picture) => {
					if (!picture || release) return;
					const upload = uploads.get(wanted) ?? {
						src: URL.createObjectURL(picture.blob),
						users: 0
					};
					release = hold(wanted, upload);
					uploads.set(wanted, upload);
				});
				stop = () => subscription.unsubscribe();
			}
		);
		return () => {
			stopped = true;
			stop?.();
			release?.();
		};
	});

	return {
		get src() {
			return src === failedSrc ? undefined : src;
		},
		fail: () => (failedSrc = src)
	};
};
