<script lang="ts">
	import * as m from '$lib/paraglide/messages';
	import CatalogCombobox from '$lib/components/catalog-combobox.svelte';
	import * as Button from '$lib/components/ui/button';
	import { Input } from '$lib/components/ui/input';
	import type { DraftIngredient } from '$lib/menu/recipe-editor-model';
	import { ingredientCatalogStore } from '$lib/stores/ingredient-catalog.js';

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
		updateIngredientUnit: (draftId: string, value: string, unitId?: string) => void;
		updateIngredientItem: (draftId: string, value: string, foodId?: string) => void;
		removeIngredient: (draftId: string) => void;
		addIngredient: () => void;
	} = $props();

	/** The food in "flour, sifted". */
	const foodIn = (text: string): string => text.trim().split(/[,;(]/, 1)[0]!.trimEnd();
</script>

<section class="grid gap-2">
	<h3 class="text-xs font-medium text-foreground">{m.menu_ingredients()}</h3>
	<div class="grid gap-2">
		{#each ingredients as ingredient, index (ingredient.draftId)}
			<div class="grid gap-2 sm:grid-cols-[4.5rem_5rem_minmax(0,1fr)_auto] sm:items-end">
				<div>
					<Input
						value={ingredient.amount}
						oninput={(event) =>
							updateIngredientAmount(ingredient.draftId, event.currentTarget.value)}
						aria-label={`Ingredient ${index + 1} amount`}
						placeholder="2"
					/>
				</div>
				<div>
					<CatalogCombobox
						kind="unit"
						class="h-7"
						freeText
						value={ingredient.unit ?? ''}
						onchange={(unit, unitId) => updateIngredientUnit(ingredient.draftId, unit, unitId)}
						label={`Ingredient ${index + 1} unit`}
						placeholder={m.menu_unit_placeholder_tablespoon()}
						searchPlaceholder={m.household_search_units()}
						options={$ingredientCatalogStore.units}
						sizeUnits={$ingredientCatalogStore.sizeUnits}
						locale={$ingredientCatalogStore.locale}
						canKeep={$ingredientCatalogStore.canKeep}
						onadd={$ingredientCatalogStore.addUnit ?? undefined}
					/>
				</div>
				<div>
					<CatalogCombobox
						kind="food"
						class="h-7"
						freeText
						nameOf={foodIn}
						value={ingredient.item}
						onchange={(item, foodId) => updateIngredientItem(ingredient.draftId, item, foodId)}
						label={`Ingredient ${index + 1}`}
						placeholder={m.menu_olive_oil()}
						searchPlaceholder={m.household_search_foods()}
						options={$ingredientCatalogStore.foods}
						locale={$ingredientCatalogStore.locale}
						canKeep={$ingredientCatalogStore.canKeep}
						onadd={$ingredientCatalogStore.addFood ?? undefined}
					/>
				</div>
				<Button.Root variant="ghost" size="sm" onclick={() => removeIngredient(ingredient.draftId)}>
					{m.menu_remove()}
				</Button.Root>
			</div>
		{/each}
	</div>
	<div>
		<Button.Root variant="outline" size="sm" class="w-full" onclick={addIngredient}>
			{m.menu_add_ingredient()}
		</Button.Root>
	</div>
</section>
