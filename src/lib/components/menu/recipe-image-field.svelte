<script lang="ts">
	import * as m from '$lib/paraglide/messages';
	import UploadIcon from '@lucide/svelte/icons/upload';
	import MealPlate from '$lib/components/dashboard/meal-plate.svelte';
	import { Input } from '$lib/components/ui/input';
	import { drawings, isLinkImage, recipeImageSrc } from '$lib/menu/recipe-image';

	/** A recipe's picture: a drawing from the library, a link, or an upload. The plate shows it live. */
	let {
		image = $bindable(''),
		title = '',
		onupload
	}: {
		image: string;
		title?: string;
		/**
		 * Stores a photo and returns the value for `image`, or undefined when something else was chosen
		 * meanwhile. Upload stays disabled until this exists.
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

<div role="group" aria-label={m.menu_picture()} class="grid gap-3 sm:grid-cols-[9rem_1fr] sm:gap-5">
	<div class="grid justify-items-center gap-2 self-start">
		<MealPlate {title} {image} class="w-32" />
		<button
			type="button"
			class="h-8 rounded-full px-3 text-xs font-semibold text-muted-foreground hover:bg-muted hover:text-foreground"
			class:invisible={!image}
			onclick={() => (image = '')}
		>
			{m.menu_remove_picture()}
		</button>
	</div>
	<div class="grid content-start gap-3">
		<div class="flex items-end gap-2">
			<label class="grid min-w-0 flex-1 gap-1 text-xs font-medium">
				{m.menu_image_url()}
				<Input
					type="url"
					value={isLinkImage(image) ? image : ''}
					oninput={(event) => (image = event.currentTarget.value)}
				/>
			</label>
			<button
				type="button"
				disabled={!onupload || uploading}
				class="inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md border border-border px-2.5 text-xs font-medium hover:bg-muted disabled:opacity-50"
				onclick={() => fileInput.click()}
			>
				<UploadIcon class="size-3.5" />
				{m.menu_upload_photo()}
			</button>
			<input
				bind:this={fileInput}
				type="file"
				accept="image/*"
				class="hidden"
				aria-hidden="true"
				tabindex="-1"
				onchange={upload}
			/>
		</div>
		{#if uploadError}<p role="alert" class="text-xs text-destructive">{uploadError}</p>{/if}
		<div class="grid gap-1">
			<p class="text-xs font-medium">{m.menu_pick_a_drawing()}</p>
			<div class="grid grid-cols-7 gap-1.5">
				{#each drawings as drawing (drawing.image)}
					<button
						type="button"
						aria-label={drawing.name}
						aria-pressed={image === drawing.image}
						title={drawing.name}
						class={[
							'aspect-square rounded-full border-2 bg-white transition-colors',
							image === drawing.image
								? 'border-[var(--brand-salmon)]'
								: 'border-border hover:border-muted-foreground'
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
		</div>
	</div>
</div>
