<script lang="ts">
	import * as m from '$lib/paraglide/messages';
	import MinusIcon from '@lucide/svelte/icons/minus';
	import PlusIcon from '@lucide/svelte/icons/plus';

	/** A meal's ingredients, already scaled to `servings`, and the control that sets how many eat. */
	let {
		ingredients = [],
		servings = $bindable(1)
	}: { ingredients?: readonly string[]; servings?: number } = $props();

	const headingId = $props.id();
	const setServings = (value: number) => {
		if (Number.isFinite(value)) servings = Math.max(1, Math.round(value));
	};
</script>

<section class="min-w-0" aria-labelledby={headingId}>
	<div class="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
		<h3 id={headingId} class="text-lg">{m.menu_ingredients()}</h3>
		<div class="flex items-center gap-1">
			<button
				type="button"
				aria-label={m.plan_fewer_servings()}
				disabled={servings <= 1}
				class="grid size-[min(2.75rem,16vw)] shrink-0 place-items-center rounded-full bg-field transition-colors hover:bg-field-hover disabled:opacity-40"
				onclick={() => setServings(servings - 1)}><MinusIcon class="size-4" /></button
			>
			<label
				class="flex items-baseline gap-1.5 pl-[min(0.5rem,2vw)] text-sm font-medium text-muted-foreground"
			>
				{m.plan_serves()}
				<input
					type="number"
					min="1"
					step="1"
					inputmode="numeric"
					value={servings}
					oninput={(event) => setServings(event.currentTarget.valueAsNumber)}
					class="w-[min(2.25rem,14vw)] border-0 bg-transparent p-0 text-center text-xl font-bold text-foreground tabular-nums"
				/>
			</label>
			<button
				type="button"
				aria-label={m.plan_more_servings()}
				class="grid size-[min(2.75rem,16vw)] shrink-0 place-items-center rounded-full bg-field transition-colors hover:bg-field-hover"
				onclick={() => setServings(servings + 1)}><PlusIcon class="size-4" /></button
			>
		</div>
	</div>
	{#if ingredients.length > 0}
		<ul class="mt-3 grid gap-3 text-base leading-snug tabular-nums">
			{#each ingredients as ingredient, index (index)}
				<li>{ingredient}</li>
			{/each}
		</ul>
	{:else}
		<p class="mt-3 text-sm text-muted-foreground">{m.plan_ingredients_are_not_saved_yet()}</p>
	{/if}
</section>
