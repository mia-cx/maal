<script lang="ts">
	import { Minus, Plus } from '@lucide/svelte';
	import * as m from '$lib/paraglide/messages';
	import { scaleIngredientText } from '$lib/recipes/ingredient-text';
	import type { Meal } from './schedule-types';

	let { meal, servings = $bindable('1') }: { meal: Meal | null; servings?: string } = $props();
	const count = $derived(Math.max(1, Math.round(Number(servings) || 1)));
	const ingredients = $derived(
		(meal?.ingredients ?? []).map((text) =>
			scaleIngredientText(text, meal?.baseServings ?? meal?.servingsPlanned ?? 1, count)
		)
	);
</script>

<section>
	<div class="flex flex-wrap items-center justify-between gap-2">
		<h3 class="font-bold">{m.menu_ingredients()}</h3>
		<div class="flex items-center gap-1">
			<label for="serves-{meal?.id}" class="mr-1 text-sm font-bold">{m.plan_serves()}</label>
			<button
				aria-label="Fewer servings"
				disabled={count <= 1}
				onclick={() => (servings = String(count - 1))}><Minus size={16} /></button
			>
			<input
				id="serves-{meal?.id}"
				type="number"
				min="1"
				step="1"
				value={servings}
				oninput={(event) => (servings = event.currentTarget.value)}
				onblur={() => (servings = String(count))}
			/>
			<button aria-label="More servings" onclick={() => (servings = String(count + 1))}
				><Plus size={16} /></button
			>
		</div>
	</div>
	{#if ingredients.length}
		<ul aria-live="polite">
			{#each ingredients as ingredient, index (index)}<li>{ingredient}</li>{/each}
		</ul>
	{:else}
		<p class="mt-3 text-sm text-muted-foreground">{m.plan_ingredients_are_not_saved_yet()}</p>
	{/if}
</section>

<style>
	button {
		height: 2.375rem;
		width: 2.375rem;
		border-radius: 100%;
		display: grid;
		place-items: center;
		background: var(--foreground);
		color: var(--background);
	}
	button:disabled {
		opacity: 0.35;
	}
	button:enabled:hover {
		outline: 2px solid var(--foreground);
		outline-offset: 2px;
	}
	input {
		appearance: textfield;
		border: 0;
		text-align: center;
		width: 2.7rem;
		padding: 0.25rem;
		background: none;
		font: inherit;
		font-weight: 800;
		font-variant-numeric: tabular-nums;
	}
	input::-webkit-inner-spin-button,
	input::-webkit-outer-spin-button {
		appearance: none;
	}
	ul {
		margin-top: 1rem;
	}
	li {
		border-top: 1px solid color-mix(in srgb, currentColor 18%, transparent);
		padding: 0.55em 0;
		overflow-wrap: anywhere;
	}
</style>
