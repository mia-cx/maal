import { uploadedPictureId } from '$lib/domain/pictures';
import { recipeImageSrc } from '$lib/menu/recipe-image';

/** Browser addresses of the uploads shown so far. A picture never changes, so its address stays valid. */
// eslint-disable-next-line svelte/prefer-svelte-reactivity -- `loaded` below carries each change.
const uploads = new Map<string, string>();

/**
 * The picture of a recipe or meal, ready for an `<img>`. `src` is empty without a picture, while an
 * upload is not on this device yet, and after `fail`, so the caller shows its design without one.
 */
export const createRecipePicture = (image: () => string | null | undefined) => {
	const id = $derived(uploadedPictureId(image()));
	let loaded = $state.raw<{ id: string; src: string }>();
	let failedSrc = $state<string>();
	const src = $derived.by(() => {
		if (!id) return recipeImageSrc(image());
		return loaded?.id === id ? loaded.src : uploads.get(id);
	});

	$effect(() => {
		const wanted = id;
		if (!wanted || uploads.has(wanted)) return;
		let stop: (() => void) | undefined;
		let stopped = false;
		// Loaded on demand, because the homepage shows plates and has no local database.
		void Promise.all([import('dexie'), import('$lib/client/local/browser')]).then(
			async ([{ liveQuery }, { getBrowserDatabase }]) => {
				const database = await getBrowserDatabase();
				if (stopped) return;
				const subscription = liveQuery(() => database.pictures.get(wanted)).subscribe((picture) => {
					if (!picture) return;
					const address = uploads.get(wanted) ?? URL.createObjectURL(picture.blob);
					uploads.set(wanted, address);
					loaded = { id: wanted, src: address };
				});
				stop = () => subscription.unsubscribe();
			}
		);
		return () => {
			stopped = true;
			stop?.();
		};
	});

	return {
		get src() {
			return src === failedSrc ? undefined : src;
		},
		fail: () => (failedSrc = src)
	};
};
