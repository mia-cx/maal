<script lang="ts">
	import * as m from '$lib/paraglide/messages';
	import MinusIcon from '@lucide/svelte/icons/minus';
	import PlusIcon from '@lucide/svelte/icons/plus';
	import { scaleIngredientText } from '$lib/recipes/ingredient-text';

	/** A meal's ingredients, scaled from the recipe's own yield to the people eating. */
	let {
		ingredients = [],
		baseServings,
		servings = $bindable(1)
	}: { ingredients?: string[]; baseServings: number; servings?: number } = $props();

	const headingId = $props.id();
	const scaled = $derived(
		ingredients.map((ingredient) => scaleIngredientText(ingredient, baseServings, servings))
	);
	const setServings = (value: number) => {
		if (Number.isFinite(value)) servings = Math.max(1, Math.round(value));
	};
</script>

<section class="min-w-0" aria-labelledby={headingId}>
	<div class="flex items-center justify-between gap-3">
		<h3 id={headingId} class="text-lg">{m.menu_ingredients()}</h3>
		<div class="flex items-center gap-1">
			<button
				type="button"
				aria-label={m.plan_fewer_servings()}
				disabled={servings <= 1}
				class="grid size-10 place-items-center rounded-full bg-muted hover:bg-accent disabled:opacity-40"
				onclick={() => setServings(servings - 1)}><MinusIcon class="size-4" /></button
			>
			<label class="flex items-baseline gap-1.5 pl-2 text-sm font-medium text-muted-foreground">
				{m.plan_serves()}
				<input
					type="number"
					min="1"
					step="1"
					inputmode="numeric"
					value={servings}
					oninput={(event) => setServings(event.currentTarget.valueAsNumber)}
					class="w-9 [appearance:textfield] border-0 bg-transparent p-0 text-center text-xl font-bold text-foreground tabular-nums [&::-webkit-inner-spin-button]:appearance-none"
				/>
			</label>
			<button
				type="button"
				aria-label={m.plan_more_servings()}
				class="grid size-10 place-items-center rounded-full bg-muted hover:bg-accent"
				onclick={() => setServings(servings + 1)}><PlusIcon class="size-4" /></button
			>
		</div>
	</div>
	{#if scaled.length > 0}
		<ul class="mt-2 divide-y divide-border text-base leading-snug tabular-nums">
			{#each scaled as ingredient, index (index)}
				<li class="py-2.5">{ingredient}</li>
			{/each}
		</ul>
	{:else}
		<p class="mt-3 text-sm text-muted-foreground">{m.plan_ingredients_are_not_saved_yet()}</p>
	{/if}
</section>
