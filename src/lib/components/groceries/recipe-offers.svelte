<script lang="ts">
	import type { RecipeOffer } from '$lib/client/groceries/recipes-with-food.js';
	import { Button } from '$lib/components/ui/button/index.js';
	import * as Popover from '$lib/components/ui/popover/index.js';
	import * as m from '$lib/paraglide/messages.js';

	/** The household's own recipes that use a food, each one tap from the plan. */
	let {
		anchor,
		food,
		recipes,
		onplan,
		onclose
	}: {
		anchor: HTMLElement | null;
		food: string;
		/** Null until they are found. */
		recipes: readonly RecipeOffer[] | null;
		onplan: (recipe: RecipeOffer) => Promise<boolean>;
		onclose: () => void;
	} = $props();

	let planned = $state<string[]>([]);
	const plan = async (recipe: RecipeOffer) => {
		planned = [...planned, recipe.id];
		if (!(await onplan(recipe))) planned = planned.filter((id) => id !== recipe.id);
	};
</script>

<Popover.Root bind:open={() => true, (open) => !open && onclose()}>
	<Popover.Content
		customAnchor={anchor}
		align="start"
		class="w-80 gap-2"
		onCloseAutoFocus={(event) => {
			event.preventDefault();
			anchor?.focus();
		}}
	>
		<h2 class="text-base leading-snug break-words">{m.pantry_recipes_with({ food })}</h2>
		<!-- Room for one recipe from the start, so the box hardly grows when they are found. -->
		<div class="min-h-13" aria-busy={recipes === null}>
			{#if recipes?.length === 0}
				<p class="py-2 text-muted-foreground">{m.pantry_no_recipes()}</p>
			{:else if recipes}
				<ul class="divide-y">
					{#each recipes as recipe (recipe.id)}
						{@const isPlanned = planned.includes(recipe.id)}
						<li class="flex min-h-13 items-center gap-3">
							<span class="min-w-0 flex-1 py-2 leading-snug break-words">{recipe.title}</span>
							<!-- Both words take their room, so the title never wraps again. -->
							<Button
								variant="secondary"
								size="sm"
								disabled={isPlanned}
								class="grid *:[grid-area:1/1]"
								aria-label={`${isPlanned ? m.pantry_planned() : m.pantry_plan()}: ${recipe.title}`}
								onclick={() => void plan(recipe)}
							>
								<span class={[isPlanned && 'invisible']}>{m.pantry_plan()}</span>
								<span class={[!isPlanned && 'invisible']}>{m.pantry_planned()}</span>
							</Button>
						</li>
					{/each}
				</ul>
			{/if}
		</div>
	</Popover.Content>
</Popover.Root>
