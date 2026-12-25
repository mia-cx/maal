<script lang="ts">
	import * as m from '$lib/paraglide/messages';
	import UploadIcon from '@lucide/svelte/icons/upload';
	import { intoView } from '$lib/components/into-view.js';
	import { Button } from '$lib/components/ui/button';
	import { Input } from '$lib/components/ui/input';
	import { drawings, isLinkImage, recipeImageSrc } from '$lib/menu/recipe-image';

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
			uploadError = error instanceof Error ? error.message : 'Could not upload that photo.';
		} finally {
			uploading = false;
		}
	};
</script>

<div role="group" aria-label={m.menu_picture()} class="grid gap-4">
	<div class="grid grid-cols-[repeat(auto-fill,minmax(3.25rem,1fr))] gap-2">
		{#each drawings as drawing (drawing.image)}
			<button
				type="button"
				aria-label={drawing.name}
				aria-pressed={image === drawing.image}
				title={drawing.name}
				class={[
					'aspect-square rounded-full bg-white p-1 ring-inset transition-shadow',
					image === drawing.image ? 'ring-4 ring-brand' : 'ring-1 ring-border hover:ring-foreground'
				]}
				onclick={() => (image = drawing.image)}
			>
				<img
					src={recipeImageSrc(drawing.image)}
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
				<UploadIcon />
				<!-- Both take their room, so the row stays as it is while a photo is prepared. -->
				<span class="grid justify-items-center *:col-start-1 *:row-start-1">
					<span class={uploading ? 'invisible' : undefined}>{m.menu_upload_photo()}</span>
					<span class={uploading ? undefined : 'invisible'}>{m.menu_uploading()}</span>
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
