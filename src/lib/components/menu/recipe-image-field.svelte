<script lang="ts">
	import * as m from '$lib/paraglide/messages';
	import { errorText } from '$lib/readable-error';
	import UploadIcon from '@lucide/svelte/icons/upload';
	import { intoView } from '$lib/components/into-view.js';
	import { Button } from '$lib/components/ui/button';
	import { Input } from '$lib/components/ui/input';
	import { drawingNames } from '$lib/menu/drawing-names';
	import { drawingIds, drawingImage, isLinkImage, recipeImageSrc } from '$lib/menu/recipe-image';

	/** Chooses a recipe's picture: a drawing from the library, a link, or an upload. The recipe's plate shows it live. */
	let {
		image = $bindable(''),
		onupload
	}: {
		image: string;
		/**
		 * Stores a photo and returns the value for `image`, or undefined when something else was chosen
		 * meanwhile. There is no upload button until this exists.
		 */
		onupload?: (file: File) => Promise<string | undefined>;
	} = $props();

	let fileInput: HTMLInputElement;
	let uploading = $state(false);
	let uploadError = $state<string | null>(null);

	const upload = async (event: Event & { currentTarget: HTMLInputElement }) => {
		const file = event.currentTarget.files?.[0];
		// Emptied now, so the same photo can be picked again. The field can be gone once it is ready.
		event.currentTarget.value = '';
		if (!file || !onupload) return;
		uploading = true;
		uploadError = null;
		try {
			const picture = await onupload(file);
			if (picture !== undefined) image = picture;
		} catch (error) {
			uploadError = errorText(error, m.menu_photo_not_uploaded());
		} finally {
			uploading = false;
		}
	};
</script>

<div role="group" aria-label={m.menu_picture()} class="grid gap-4">
	<div class="grid grid-cols-[repeat(auto-fill,minmax(3.25rem,1fr))] gap-2">
		{#each drawingIds as id (id)}
			{@const drawing = drawingImage(id)}
			<button
				type="button"
				aria-label={drawingNames[id]()}
				aria-pressed={image === drawing}
				title={drawingNames[id]()}
				class={[
					'aspect-square rounded-full bg-white p-1 ring-inset transition-shadow',
					image === drawing ? 'ring-4 ring-brand' : 'ring-1 ring-border hover:ring-foreground'
				]}
				onclick={() => (image = drawing)}
			>
				<img
					src={recipeImageSrc(drawing)}
					alt=""
					loading="lazy"
					class="size-full rounded-full object-cover"
				/>
			</button>
		{/each}
	</div>
	<div class="flex flex-wrap items-end gap-2">
		<label class="grid min-w-0 flex-[1_1_12rem] gap-1.5 text-sm font-semibold">
			{m.menu_image_url()}
			<Input
				type="url"
				placeholder="https://"
				value={isLinkImage(image) ? image : ''}
				oninput={(event) => (image = event.currentTarget.value)}
			/>
		</label>
		{#if onupload}
			<Button variant="secondary" disabled={uploading} onclick={() => fileInput.click()}>
				<!-- Both take their room, so the row stays as it is while a photo is prepared. -->
				<span class="grid justify-items-center *:col-start-1 *:row-start-1">
					{#each [{ label: m.menu_upload_photo(), shown: !uploading }, { label: m.menu_uploading(), shown: uploading }] as { label, shown } (label)}
						<span class={['inline-flex items-center gap-2', !shown && 'invisible']}>
							<UploadIcon />
							{label}
						</span>
					{/each}
				</span>
			</Button>
		{/if}
		<input
			bind:this={fileInput}
			type="file"
			accept="image/*"
			class="hidden"
			aria-hidden="true"
			tabindex="-1"
			onchange={upload}
		/>
		<Button variant="ghost" class={image ? undefined : 'invisible'} onclick={() => (image = '')}>
			{m.menu_remove_picture()}
		</Button>
	</div>
	{#if uploadError}
		<p role="alert" class="text-sm text-destructive" {@attach intoView}>{uploadError}</p>
	{/if}
</div>
