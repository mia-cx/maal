<script lang="ts">
	import {
		forgetPantryItems,
		pantryChange,
		saveGroceries,
		type GroceryChange,
		type GroceryCommandContext
	} from '$lib/client/groceries/commands.js';
	import { recipesWithFood, type RecipeOffer } from '$lib/client/groceries/recipes-with-food.js';
	import type { MaalDatabase } from '$lib/client/local/database.js';
	import { planRecipeAsMeal } from '$lib/client/meals/commands.js';
	import PantryList, { type PantryPatch } from '$lib/components/groceries/pantry-list.svelte';
	import OpeningPlace from '$lib/components/opening-place.svelte';
	import PageHeader from '$lib/components/page-header.svelte';
	import StartPlace from '$lib/components/start-place.svelte';
	import { pantryView, type PantryView } from '$lib/domain/groceries/list.js';
	import type { PantryItem } from '$lib/domain/groceries/schema.js';
	import { Kitchen } from '$lib/groceries/kitchen.svelte.js';
	import * as m from '$lib/paraglide/messages.js';
	import { errorText } from '$lib/readable-error.js';
	import { bindIngredientCatalog, ingredientCatalogStore } from '$lib/stores/ingredient-catalog.js';

	let saveError = $state<string | null>(null);

	// Only meals that have passed or are for today can have used something up.
	const kitchen: Kitchen = new Kitchen(() => days);
	const today = $derived(kitchen.view && kitchen.today);
	const days = $derived(today ? { start: today, end: today } : null);
	const items = $derived(kitchen.facts && pantryView(kitchen.facts));

	$effect(() => (kitchen.database ? bindIngredientCatalog(kitchen.database) : undefined));

	/** Saves what `changesFor` makes, and returns the changes that take it back. */
	const save = async (
		changesFor: (
			database: MaalDatabase,
			context: GroceryCommandContext
		) => GroceryChange[] | Promise<GroceryChange[]>
	): Promise<GroceryChange[] | null> => {
		saveError = null;
		try {
			const { database, context } = await kitchen.open();
			return await saveGroceries(database, context, await changesFor(database, context));
		} catch (cause) {
			saveError = errorText(cause, m.notice_change_not_saved());
			return null;
		}
	};

	const noAmount = { quantity: null, unitId: null, countedAt: null };
	const change = (item: PantryItem, { amount, ...patch }: PantryPatch) =>
		save(async (database, context) => [
			await pantryChange(database, context, item.foodId, {
				...patch,
				// Nothing is left of a food that is out.
				...(patch.status === 'out' || amount === null ? noAmount : {}),
				...(amount && {
					...amount,
					status: 'have' as const,
					countedAt: new Date().toISOString() as `${string}Z`
				})
			})
		]);

	/** A food that is not in sight can still have a record, with an amount that meals have used up. */
	const add = (foodId: string) => {
		const isHere = items?.some((view) =>
			[view.item, ...view.others].some((item) => item.foodId === foodId)
		);
		return save(async (database, context) => [
			await pantryChange(database, context, foodId, {
				status: 'have',
				...(isHere ? {} : noAmount)
			})
		]);
	};

	const remove = async (view: PantryView) => {
		const takeBack = await save(() => forgetPantryItems([view.item, ...view.others]));
		return takeBack && (async () => void (await save(() => takeBack)));
	};

	const findRecipes = async (item: PantryItem): Promise<RecipeOffer[]> => {
		const { database, view, facts } = kitchen;
		if (!database || !view) return [];
		const merged = Object.entries(facts?.mergedFoods ?? {});
		const current = facts?.mergedFoods[item.foodId] ?? item.foodId;
		const foods = new Set([current, ...merged.flatMap(([id, to]) => (to === current ? [id] : []))]);
		return recipesWithFood(database, view.userId, foods);
	};

	/** Without a day, so it waits on the tray of the plan. */
	const plan = async ({ id }: RecipeOffer): Promise<boolean> => {
		saveError = null;
		try {
			const { database, context } = await kitchen.open();
			const { userId, defaultServings } = kitchen.view!;
			await planRecipeAsMeal(database, { ...context, reporterUserId: userId }, id, {
				date: null,
				plannedYield: defaultServings
			});
			return true;
		} catch (cause) {
			saveError = errorText(cause, m.notice_change_not_saved());
			return false;
		}
	};
</script>

<svelte:head><title>{m.app_pantry_maal()}</title></svelte:head>

{#if kitchen.view}
	{#key `${kitchen.view.profileId}:${kitchen.view.householdId}`}
		<PantryList
			{items}
			words={kitchen.words}
			catalog={$ingredientCatalogStore}
			readOnly={kitchen.view.readOnly}
			error={kitchen.error ?? saveError}
			onchange={(item, patch) => void change(item, patch)}
			onremove={remove}
			onadd={(foodId) => void add(foodId)}
			onfindrecipes={findRecipes}
			onplan={plan}
		/>
	{/key}
{:else if kitchen.error || !kitchen.database}
	<OpeningPlace error={kitchen.error} />
{:else if kitchen.wasRead}
	<section class="flex h-full flex-col">
		<PageHeader title={m.app_pantry()} />
		<div class="grid min-h-0 flex-1 place-items-center overflow-y-auto pb-20">
			<StartPlace database={kitchen.database} signInTitle={m.pantry_sign_in()} />
		</div>
	</section>
{/if}
