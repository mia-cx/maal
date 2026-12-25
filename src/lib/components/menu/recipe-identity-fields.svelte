<script lang="ts">
	import * as m from '$lib/paraglide/messages';
	import MealPlate from '$lib/components/dashboard/meal-plate.svelte';
	import { Button } from '$lib/components/ui/button';
	import { Input } from '$lib/components/ui/input';
	import { Textarea } from '$lib/components/ui/textarea';
	import RecipeImageField from './recipe-image-field.svelte';

	/** What a recipe is: its plate, its name, how long it takes, and how many it feeds. */
	let {
		title = $bindable(''),
		description = $bindable(''),
		image = $bindable(''),
		prepTimeMinutes = $bindable(''),
		cookTimeMinutes = $bindable(''),
		recipeYield = $bindable(''),
		onupload
	}: {
		title: string;
		description: string;
		image: string;
		prepTimeMinutes: string;
		cookTimeMinutes: string;
		recipeYield: string;
		/** Stores a photo and returns the value a recipe keeps for it, unless something else was chosen. */
		onupload?: (file: File) => Promise<string | undefined>;
	} = $props();

	const pickerId = $props.id();
	let pickingPicture = $state(false);
</script>

<div class="grid gap-x-8 gap-y-5 sm:grid-cols-[11rem_minmax(0,1fr)]">
	<div class="grid content-start justify-items-center gap-2">
		<MealPlate {title} {image} cookMinutes={Number(cookTimeMinutes) || 0} class="w-40" />
		<Button
			variant="ghost"
			size="sm"
			aria-expanded={pickingPicture}
			aria-controls={pickerId}
			onclick={() => (pickingPicture = !pickingPicture)}
		>
			{m.menu_change_picture()}
		</Button>
	</div>

	<div class="grid content-start gap-4">
		<label class="grid gap-1.5 text-sm font-semibold">
			{m.menu_title()}
			<Input bind:value={title} />
		</label>
		<div class="grid grid-cols-[repeat(auto-fit,minmax(min(5.5rem,100%),1fr))] gap-2 sm:gap-3">
			<label class="grid content-end gap-1.5 text-sm font-semibold">
				{m.menu_prep_minutes()}
				<Input type="number" min="0" bind:value={prepTimeMinutes} />
			</label>
			<label class="grid content-end gap-1.5 text-sm font-semibold">
				{m.menu_cook_minutes()}
				<Input type="number" min="0" bind:value={cookTimeMinutes} />
			</label>
			<label class="grid content-end gap-1.5 text-sm font-semibold">
				{m.plan_serves()}
				<Input type="number" min="1" step="1" bind:value={recipeYield} />
			</label>
		</div>
	</div>

	<!-- Hidden, not gone, so an upload finishes after someone closes it. -->
	<div id={pickerId} hidden={!pickingPicture} class="sm:col-span-2">
		<RecipeImageField bind:image {onupload} />
	</div>

	<label class="grid gap-1.5 text-sm font-semibold sm:col-span-2">
		{m.menu_description()}
		<Textarea bind:value={description} class="min-h-16" />
	</label>
</div>
