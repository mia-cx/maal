<script lang="ts">
	import PlusIcon from '@lucide/svelte/icons/plus';
	import XIcon from '@lucide/svelte/icons/x';

	import * as m from '$lib/paraglide/messages';
	import { leave } from '$lib/components/glide.js';
	import CatalogCombobox from '$lib/components/catalog-combobox.svelte';
	import { Button } from '$lib/components/ui/button';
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

	const headingId = $props.id();
	let list = $state<HTMLElement>();
	const removeRow = (index: number, draftId: string) =>
		list && leave(list, [list.children[index]!], () => removeIngredient(draftId));
	/** The food in "flour, sifted". */
	const foodIn = (text: string): string => text.trim().split(/[,;(]/, 1)[0]!.trimEnd();
</script>

<section aria-labelledby={headingId} class="@container/ingredients grid gap-3">
	<h3 id={headingId} class="text-lg">{m.menu_ingredients()}</h3>
	<div bind:this={list} class="grid gap-5 @min-[34rem]/ingredients:gap-2">
		{#each ingredients as ingredient, index (ingredient.draftId)}
			<!-- On a phone the food gets its own line under its amount, and with large text the unit too. -->
			<div
				class="grid grid-cols-[minmax(0,1fr)_2.75rem] gap-2 @min-[16rem]/ingredients:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_2.75rem] @min-[34rem]/ingredients:grid-cols-[5.5rem_6.5rem_minmax(0,1fr)_2.75rem]"
			>
				<Input
					value={ingredient.amount}
					oninput={(event) => updateIngredientAmount(ingredient.draftId, event.currentTarget.value)}
					aria-label={m.menu_ingredient_amount({ number: index + 1 })}
					placeholder="2"
				/>
				<CatalogCombobox
					kind="unit"
					class="@max-[16rem]/ingredients:order-1 @max-[16rem]/ingredients:col-span-2"
					freeText
					value={ingredient.unit ?? ''}
					onchange={(unit, unitId) => updateIngredientUnit(ingredient.draftId, unit, unitId)}
					label={m.menu_ingredient_unit({ number: index + 1 })}
					placeholder={m.menu_unit_placeholder_tablespoon()}
					searchPlaceholder={m.household_search_units()}
					options={$ingredientCatalogStore.units}
					sizeUnits={$ingredientCatalogStore.sizeUnits}
					locale={$ingredientCatalogStore.locale}
					canKeep={$ingredientCatalogStore.canKeep}
					onadd={$ingredientCatalogStore.addUnit ?? undefined}
				/>
				<CatalogCombobox
					kind="food"
					class="@max-[34rem]/ingredients:order-last @max-[34rem]/ingredients:col-span-2"
					freeText
					nameOf={foodIn}
					value={ingredient.item}
					onchange={(item, foodId) => updateIngredientItem(ingredient.draftId, item, foodId)}
					label={m.menu_ingredient({ number: index + 1 })}
					placeholder={m.menu_olive_oil()}
					searchPlaceholder={m.household_search_foods()}
					options={$ingredientCatalogStore.foods}
					locale={$ingredientCatalogStore.locale}
					canKeep={$ingredientCatalogStore.canKeep}
					onadd={$ingredientCatalogStore.addFood ?? undefined}
				/>
				<Button
					variant="ghost"
					size="icon"
					class="text-muted-foreground"
					aria-label={m.menu_remove_ingredient({ position: index + 1 })}
					title={m.menu_remove()}
					onclick={() => void removeRow(index, ingredient.draftId)}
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
