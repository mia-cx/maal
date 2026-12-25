<script lang="ts">
	import PlusIcon from '@lucide/svelte/icons/plus';
	import XIcon from '@lucide/svelte/icons/x';

	import * as m from '$lib/paraglide/messages';
	import { Button } from '$lib/components/ui/button';
	import { Input } from '$lib/components/ui/input';
	import type { DraftIngredient } from '$lib/menu/recipe-editor-model';

	let {
		ingredients,
		updateIngredientAmount,
		updateIngredientUnit,
		updateIngredientItem,
		removeIngredient,
		addIngredient
	}: {
		ingredients: DraftIngredient[];
		updateIngredientAmount: (draftId: string, value: string) => void;
		updateIngredientUnit: (draftId: string, value: string) => void;
		updateIngredientItem: (draftId: string, value: string) => void;
		removeIngredient: (draftId: string) => void;
		addIngredient: () => void;
	} = $props();

	const headingId = $props.id();
</script>

<section aria-labelledby={headingId} class="grid gap-3">
	<h3 id={headingId} class="text-lg">{m.menu_ingredients()}</h3>
	<div class="grid gap-5 sm:gap-2">
		{#each ingredients as ingredient, index (ingredient.draftId)}
			<!-- On a phone the food gets its own line under its amount. -->
			<div
				class="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_2.75rem] gap-2 sm:grid-cols-[5.5rem_6.5rem_minmax(0,1fr)_2.75rem]"
			>
				<Input
					value={ingredient.amount}
					oninput={(event) => updateIngredientAmount(ingredient.draftId, event.currentTarget.value)}
					aria-label={`Ingredient ${index + 1} amount`}
					placeholder="2"
				/>
				<Input
					value={ingredient.unit ?? ''}
					oninput={(event) => updateIngredientUnit(ingredient.draftId, event.currentTarget.value)}
					aria-label={`Ingredient ${index + 1} unit`}
					placeholder={m.menu_unit_placeholder_tablespoon()}
				/>
				<Input
					class="max-sm:order-last max-sm:col-span-2"
					value={ingredient.item}
					oninput={(event) => updateIngredientItem(ingredient.draftId, event.currentTarget.value)}
					aria-label={`Ingredient ${index + 1}`}
					placeholder={m.menu_olive_oil()}
				/>
				<Button
					variant="ghost"
					size="icon"
					class="text-muted-foreground"
					aria-label={m.menu_remove_ingredient({ position: index + 1 })}
					title={m.menu_remove()}
					onclick={() => removeIngredient(ingredient.draftId)}
				>
					<XIcon />
				</Button>
			</div>
		{/each}
	</div>
	<div>
		<Button variant="secondary" onclick={addIngredient}>
			<PlusIcon />
			{m.menu_add_ingredient()}
		</Button>
	</div>
</section>
