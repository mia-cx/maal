<script lang="ts">
	import { slide } from 'svelte/transition';
	import { prefersReducedMotion } from 'svelte/motion';
	import ChevronDownIcon from '@lucide/svelte/icons/chevron-down';
	import Trash2Icon from '@lucide/svelte/icons/trash-2';
	import Undo2Icon from '@lucide/svelte/icons/undo-2';

	import * as m from '$lib/paraglide/messages';
	import { getLocale } from '$lib/paraglide/runtime';
	import { errorText } from '$lib/readable-error';
	import MealPlate from '$lib/components/dashboard/meal-plate.svelte';
	import { leave } from '$lib/components/glide.js';
	import { intoView } from '$lib/components/into-view.js';
	import DeleteConfirmDialog from '$lib/components/delete-confirm-dialog.svelte';
	import { Button } from '$lib/components/ui/button';
	import { Checkbox } from '$lib/components/ui/checkbox';
	import { toggleMenuSelection } from '$lib/menu/menu-selection';
	import type { RecipeMenuItem } from '$lib/menu/menu-types';
	import SelectionBar from './selection-bar.svelte';

	/** The recipes someone archived, tucked away under the menu until they want one back. */
	let {
		recipes,
		barHeight = $bindable(0),
		onpick,
		onrestore,
		onpermanentdelete
	}: {
		recipes: RecipeMenuItem[];
		/** The height of the selection bar while recipes are ticked here. */
		barHeight?: number;
		/** Someone ticks a recipe here, so a selection anywhere else ends. */
		onpick?: () => void;
		onrestore?: (recipe: RecipeMenuItem) => void | Promise<void>;
		onpermanentdelete?: (recipes: RecipeMenuItem[]) => void | Promise<void>;
	} = $props();

	const listId = $props.id();
	let open = $state(false);
	let list = $state<HTMLElement>();
	let pickedIds = $state<string[]>([]);
	let lastPickedId = $state<string | null>(null);
	let rangeSelection = false;
	let busy = $state(false);
	let error = $state<string | null>(null);
	let toDelete = $state<RecipeMenuItem[]>([]);
	let deleteOpen = $state(false);

	/** Ticked recipes that are still in the archive. */
	const picked = $derived(recipes.filter(({ id }) => pickedIds.includes(id)));

	const recipeWord = (count: number): string =>
		count === 1 ? m.menu_recipe_word_singular() : m.menu_recipe_word_plural();
	const mealWord = (count: number): string =>
		count === 1 ? m.menu_linked_meal_word_singular() : m.menu_linked_meal_word_plural();
	const deleteTarget = $derived(
		toDelete.length === 1
			? (toDelete[0]?.title ?? m.menu_this_recipe())
			: `${toDelete.length} ${recipeWord(toDelete.length)}`
	);

	const dateFormat = new Intl.DateTimeFormat(getLocale(), { day: 'numeric', month: 'long' });
	const archivedLabel = (archivedAt?: string): string =>
		archivedAt
			? m.menu_archived_recipe_status({ date: dateFormat.format(new Date(archivedAt)) })
			: m.menu_archived_recipe_status_no_date();

	/** Ends the selection here. */
	export const clear = () => {
		pickedIds = [];
		lastPickedId = null;
	};

	const toggle = (recipe: RecipeMenuItem, selected: boolean, range: boolean) => {
		onpick?.();
		pickedIds = toggleMenuSelection({
			items: recipes,
			selectedIds: picked.map(({ id }) => id),
			lastSelectedId: lastPickedId,
			itemId: recipe.id,
			selected,
			range
		});
		lastPickedId = recipe.id;
	};

	/** Does something that takes these recipes out of the archive. */
	const run = async (gone: readonly RecipeMenuItem[], action: () => unknown) => {
		busy = true;
		error = null;
		try {
			if (list) {
				const rows = [...list.children];
				const ids = gone.map(({ id }) => id);
				await leave(
					list,
					rows.filter((_, index) => ids.includes(recipes[index]?.id ?? '')),
					action
				);
			} else await action();
			clear();
			deleteOpen = false;
		} catch (cause) {
			error = errorText(cause, m.notice_change_not_saved());
		} finally {
			busy = false;
		}
	};
	const restore = (selected: readonly RecipeMenuItem[]) =>
		run(selected, () => Promise.all(selected.map((recipe) => onrestore?.(recipe))));

	const askDelete = (selected: RecipeMenuItem[]) => {
		toDelete = selected;
		error = null;
		deleteOpen = true;
	};
</script>

<section>
	<h2>
		<button
			type="button"
			aria-expanded={open}
			aria-controls={listId}
			class="-ml-4 inline-flex h-11 items-center gap-2 rounded-full px-4 text-base font-semibold text-muted-foreground transition-colors hover:bg-field hover:text-foreground"
			onclick={() => (open = !open)}
		>
			{m.menu_archive_with_count({ count: recipes.length })}
			<ChevronDownIcon class={['size-4 transition-transform', open && 'rotate-180']} />
		</button>
	</h2>
	{#if error && !deleteOpen}
		<p role="alert" class="mt-2 text-sm text-destructive" {@attach intoView}>{error}</p>
	{/if}
	{#if open}
		<ul
			bind:this={list}
			id={listId}
			class="mt-2 grid max-w-3xl gap-1"
			transition:slide={{ duration: prefersReducedMotion.current ? 0 : 200 }}
		>
			{#each recipes as recipe (recipe.id)}
				<li class="flex min-w-0 flex-wrap items-center gap-3 py-2 sm:gap-4">
					<Checkbox
						class="ml-1"
						checked={pickedIds.includes(recipe.id)}
						aria-label={m.menu_select_recipe({ title: recipe.title })}
						onpointerdown={(event) => (rangeSelection = event.shiftKey)}
						onkeydown={(event) => {
							if (event.key === ' ' || event.key === 'Enter') rangeSelection = event.shiftKey;
						}}
						onCheckedChange={(checked) => {
							toggle(recipe, checked, rangeSelection);
							rangeSelection = false;
						}}
					/>
					<MealPlate
						title={recipe.title}
						image={recipe.image}
						state="skipped"
						class="w-14 shrink-0"
					/>
					<div class="min-w-0 flex-[1_1_7.5rem] wrap-anywhere">
						<p class="font-display leading-tight font-medium">{recipe.title}</p>
						<p class="mt-0.5 text-sm text-muted-foreground">
							{archivedLabel(recipe.archivedAt)}
							{#if recipe.plannedCount}
								· {m.menu_linked_meals_count({
									count: recipe.plannedCount,
									mealWord: mealWord(recipe.plannedCount)
								})}
							{/if}
						</p>
					</div>
					<div class="ml-auto flex items-center gap-3 sm:gap-4">
						<Button
							variant="secondary"
							size="sm"
							class="max-sm:w-9 max-sm:px-0"
							disabled={busy}
							aria-label={m.menu_restore()}
							title={m.menu_restore()}
							onclick={() => void restore([recipe])}
						>
							<Undo2Icon class="sm:hidden" />
							<span class="max-sm:hidden">{m.menu_restore()}</span>
						</Button>
						<Button
							variant="ghost"
							size="icon-sm"
							disabled={busy}
							aria-label={m.menu_delete_forever()}
							title={m.menu_delete_forever()}
							onclick={() => askDelete([recipe])}
						>
							<Trash2Icon />
						</Button>
					</div>
				</li>
			{/each}
		</ul>
	{/if}
</section>

<SelectionBar bind:height={barHeight} count={picked.length} onclear={clear}>
	<Button variant="ghost" size="sm" disabled={busy} onclick={() => void restore(picked)}>
		{m.menu_restore()}
	</Button>
	<Button variant="ghost" size="sm" disabled={busy} onclick={() => askDelete(picked)}>
		{m.menu_delete_forever()}
	</Button>
</SelectionBar>

<DeleteConfirmDialog
	bind:open={deleteOpen}
	title={m.menu_permanently_delete_recipes_title({
		count: toDelete.length,
		recipeWord: recipeWord(toDelete.length)
	})}
	description={m.menu_permanently_delete_recipes_description({ target: deleteTarget })}
	confirmLabel={m.menu_delete_recipes_and_meals({
		count: toDelete.length,
		recipeWord: recipeWord(toDelete.length)
	})}
	{busy}
	{error}
	onconfirm={() => run(toDelete, () => onpermanentdelete?.(toDelete))}
/>
