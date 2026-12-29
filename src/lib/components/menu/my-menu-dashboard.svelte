<script lang="ts">
	import { untrack, type ComponentProps } from 'svelte';
	import PlusIcon from '@lucide/svelte/icons/plus';
	import SearchIcon from '@lucide/svelte/icons/search';

	import type { UnfinishedRecipe } from '$lib/client/local/unfinished.js';
	import * as m from '$lib/paraglide/messages';
	import { afterPaint } from '$lib/after-paint';
	import { errorText, ReadableError } from '$lib/readable-error';
	import EmptyPlace from '$lib/components/empty-place.svelte';
	import { leave } from '$lib/components/glide.js';
	import { intoView } from '$lib/components/into-view.js';
	import NoticeStrip from '$lib/components/notice-strip.svelte';
	import PageHeader from '$lib/components/page-header.svelte';
	import UnreadableRecordsNotice from '$lib/components/unreadable-records-notice.svelte';
	import { Button } from '$lib/components/ui/button';
	import { Input } from '$lib/components/ui/input';
	import { toggleMenuSelection } from '$lib/menu/menu-selection';
	import type { PictureChoice, RecipeMenuItem } from '$lib/menu/menu-types';
	import { createDraftRecipe } from '$lib/menu/recipe-draft';
	import { keepRecipePlaces, rankRecipeWindow } from '$lib/menu/recipe-ranking';
	import ArchivedRecipes from './archived-recipes.svelte';
	import MyMenuRecipeSheet from './recipe-edit-sheet.svelte';
	import RecipeMenuCard from './recipe-menu-card.svelte';
	import SelectionBar from './selection-bar.svelte';
	import UndoArchiveBar from './undo-archive-bar.svelte';

	let {
		recipes = [],
		archivedRecipes = [],
		unreadable = {},
		error = null,
		pictureError = null,
		onsave,
		ondelete,
		onrestore,
		onpermanentdelete,
		onopen,
		onimporturl = async () => {
			throw new ReadableError(m.menu_url_import_requires_plan());
		},
		onupload,
		unfinished = null,
		onkeep
	}: {
		recipes?: RecipeMenuItem[];
		archivedRecipes?: RecipeMenuItem[];
		/** How many damaged records the route left out of the lists and their counters. */
		unreadable?: ComponentProps<typeof UnreadableRecordsNotice>;
		/** Why some of the menu could not be read. What was read still shows. */
		error?: string | null;
		/** Why a photo did not reach its recipe, which was saved before the photo was ready. */
		pictureError?: string | null;
		onopen?: (recipe: RecipeMenuItem) => void;
		onsave?: (recipe: RecipeMenuItem, picture: PictureChoice) => void | Promise<void>;
		ondelete?: (recipe: RecipeMenuItem) => void | Promise<void>;
		onrestore?: (recipe: RecipeMenuItem) => void | Promise<void>;
		onpermanentdelete?: (recipes: RecipeMenuItem[]) => void | Promise<void>;
		onimporturl?: (url: string) => Promise<RecipeMenuItem>;
		onupload?: (file: File) => Promise<string>;
		/** A recipe someone left open to look at the plans. The menu starts with it open again. */
		unfinished?: UnfinishedRecipe | null;
		/** Stores an open recipe for that. */
		onkeep?: (unfinished: UnfinishedRecipe) => Promise<void>;
	} = $props();

	const openAtStart = untrack(() => unfinished?.recipe);
	const isNewAtStart = openAtStart?.id.startsWith('draft-recipe-') ?? false;
	let draftRecipe = $state<RecipeMenuItem | null>(isNewAtStart ? openAtStart! : null);
	let selectedRecipeId = $state<string | null>(isNewAtStart ? null : (openAtStart?.id ?? null));
	// A saved recipe can be gone by now, from another device.
	let sheetOpen = $state(
		isNewAtStart || untrack(() => recipes.some(({ id }) => id === openAtStart?.id))
	);
	let archiveBusy = $state(false);
	let archiveError = $state<string | null>(null);
	/** Shows every checkbox, for people without a pointer to hover with. */
	let selecting = $state(false);
	let selectedRecipeIds = $state<string[]>([]);
	let lastSelectedRecipeId = $state<string | null>(null);
	let recipeSearchQuery = $state('');
	/**
	 * Initial card window and the step each scroll adds. A bigger screen gets the next step right
	 * after the first, so this only bounds how many cards one search or scroll draws in one go.
	 */
	const RECIPE_WINDOW_SIZE = 24;
	let displayedRecipeLimit = $state(RECIPE_WINDOW_SIZE);
	/** Follows the search field once a letter is on screen, so typing never waits for the results. */
	let searchedQuery = $state('');
	let screenScrollElement = $state<HTMLElement>();
	let recipeScrollElement = $state<HTMLElement>();
	let menuBarHeight = $state(0);
	let archiveBarHeight = $state(0);
	let undoBarHeight = $state(0);
	let undoButton = $state<HTMLElement | null>(null);
	/** The button that had the focus is gone, so Undo gets it as soon as it shows. */
	let undoGetsFocus = $state(false);
	let gridElement = $state<HTMLElement>();
	/** The last recipes someone archived, for as long as they can take it back in one tap. */
	let justArchivedIds = $state<string[]>([]);
	let loadMoreElement = $state<HTMLElement>();
	/** The menu and the archive share one selection bar's place, so only one of them has a selection. */
	let archive = $state<ReturnType<typeof ArchivedRecipes>>();

	const selectedRecipe = $derived(
		draftRecipe ?? recipes.find((recipe) => recipe.id === selectedRecipeId) ?? null
	);
	/** For as long as the menu is open, so nobody taps a recipe that just moved. */
	const placeOf = keepRecipePlaces();
	const rankedRecipeWindow = $derived(
		rankRecipeWindow(recipes, searchedQuery, displayedRecipeLimit, placeOf)
	);
	const displayedRecipes = $derived(rankedRecipeWindow.recipes);
	const hasHiddenRecipes = $derived(rankedRecipeWindow.total > displayedRecipes.length);
	const selectedRecipes = $derived(
		displayedRecipes.filter((recipe) => selectedRecipeIds.includes(recipe.id))
	);

	const undoable = $derived(archivedRecipes.filter(({ id }) => justArchivedIds.includes(id)));

	$effect(() => {
		const query = recipeSearchQuery;
		if (query === untrack(() => searchedQuery)) return;
		return afterPaint(() => {
			searchedQuery = query;
			displayedRecipeLimit = RECIPE_WINDOW_SIZE;
		});
	});

	$effect(() => {
		if (!undoGetsFocus || !undoButton) return;
		undoGetsFocus = false;
		if (document.activeElement === document.body) undoButton.focus();
	});

	// Re-created after every window growth, so it keeps loading while the sentinel stays in range.
	$effect(() => {
		const limit = displayedRecipeLimit;
		if (!loadMoreElement || !hasHiddenRecipes) return;
		const observer = new IntersectionObserver(
			(entries) => {
				if (entries.some((entry) => entry.isIntersecting)) {
					displayedRecipeLimit = limit + RECIPE_WINDOW_SIZE;
				}
			},
			{
				// With large text on a phone the whole screen scrolls instead of the list.
				root:
					recipeScrollElement && getComputedStyle(recipeScrollElement).overflowY === 'visible'
						? screenScrollElement
						: recipeScrollElement,
				rootMargin: '480px 0px'
			}
		);
		observer.observe(loadMoreElement);
		return () => observer.disconnect();
	});

	// A recipe that leaves the list, by a search or another tab, is no longer selected.
	$effect(() => {
		if (selectedRecipes.length < selectedRecipeIds.length) {
			selectedRecipeIds = selectedRecipes.map(({ id }) => id);
		}
		if (lastSelectedRecipeId && !displayedRecipes.some(({ id }) => id === lastSelectedRecipeId)) {
			lastSelectedRecipeId = null;
		}
	});

	const openRecipe = (recipe: RecipeMenuItem) => {
		draftRecipe = null;
		selectedRecipeId = recipe.id;
		sheetOpen = true;
		onopen?.(recipe);
	};

	const openAddRecipe = () => {
		selectedRecipeId = null;
		draftRecipe = createDraftRecipe(() => crypto.randomUUID());
		sheetOpen = true;
	};

	const saveRecipeFromSheet = async (recipe: RecipeMenuItem, picture: PictureChoice) => {
		await onsave?.(recipe, picture);
		draftRecipe = null;
		selectedRecipeId = recipe.id.startsWith('draft-recipe-') ? null : recipe.id;
	};

	const clearSelection = () => {
		selecting = false;
		archiveError = null;
		justArchivedIds = [];
		selectedRecipeIds = [];
		lastSelectedRecipeId = null;
	};

	const startSelecting = () => {
		archive?.clear();
		justArchivedIds = [];
		selecting = true;
	};

	const toggleRecipeSelection = (recipe: RecipeMenuItem, selected: boolean, range = false) => {
		archive?.clear();
		justArchivedIds = [];
		selectedRecipeIds = toggleMenuSelection({
			items: displayedRecipes,
			selectedIds: selectedRecipeIds,
			lastSelectedId: lastSelectedRecipeId,
			itemId: recipe.id,
			selected,
			range
		});
		lastSelectedRecipeId = recipe.id;
	};

	const archiveRecipes = async (gone: readonly RecipeMenuItem[]) => {
		const ids = gone.map(({ id }) => id);
		const cards = [...(gridElement?.children ?? [])].filter((_, index) =>
			ids.includes(displayedRecipes[index]?.id ?? '')
		);
		const write = () => Promise.all(gone.map((recipe) => ondelete?.(recipe)));
		archiveBusy = true;
		archiveError = null;
		try {
			await (gridElement ? leave(gridElement, cards, write) : write());
			clearSelection();
			justArchivedIds = ids;
		} catch (error) {
			archiveError = errorText(error, m.notice_change_not_saved());
		} finally {
			archiveBusy = false;
		}
	};

	const archiveSelectedRecipes = async () => {
		await archiveRecipes(selectedRecipes);
		undoGetsFocus = justArchivedIds.length > 0;
	};

	const undoArchive = async () => {
		const back = undoable;
		justArchivedIds = [];
		try {
			await Promise.all(back.map((recipe) => onrestore?.(recipe)));
		} catch (error) {
			archiveError = errorText(error, m.notice_change_not_saved());
		}
	};
</script>

<section class="relative h-full min-w-0 overflow-hidden bg-background text-foreground">
	<!-- With large text on a phone, the header scrolls away to leave room for the recipes. -->
	<div
		bind:this={screenScrollElement}
		class="flex h-full flex-col @max-[16rem]/dashboard-main:overflow-x-hidden @max-[16rem]/dashboard-main:overflow-y-auto"
	>
		<PageHeader title={m.app_my_menu()}>
			{#if recipes.length}
				<div
					class="order-last flex w-full flex-wrap items-center gap-2 @min-[52rem]/dashboard-main:order-none @min-[52rem]/dashboard-main:w-auto"
				>
					<label class="relative min-w-0 flex-[1_1_9rem] @min-[52rem]/dashboard-main:w-72">
						<span class="sr-only">{m.menu_search_recipes()}</span>
						<SearchIcon
							class="pointer-events-none absolute top-1/2 left-4 size-4 -translate-y-1/2 text-muted-foreground"
						/>
						<Input
							bind:value={recipeSearchQuery}
							placeholder={m.menu_search_recipes_2()}
							class="pl-11"
						/>
					</label>
					<Button
						variant="ghost"
						aria-pressed={selecting}
						class="aria-pressed:bg-field"
						onclick={() => (selecting ? clearSelection() : startSelecting())}
					>
						{m.menu_select()}
					</Button>
				</div>
				<Button
					class="max-sm:w-11 max-sm:px-0"
					aria-label={m.menu_add_recipe()}
					onclick={openAddRecipe}
				>
					<PlusIcon strokeWidth={3} />
					<span class="max-sm:hidden">{m.menu_add_recipe()}</span>
				</Button>
			{/if}
		</PageHeader>
		{#if error}<NoticeStrip role="alert" recovery><p>{error}</p></NoticeStrip>{/if}
		{#if pictureError}
			<div class="shrink-0" {@attach intoView}>
				<NoticeStrip role="alert"><p>{pictureError}</p></NoticeStrip>
			</div>
		{/if}
		{#if archiveError && !selectedRecipes.length}
			<div class="shrink-0" {@attach intoView}>
				<NoticeStrip role="alert"><p>{archiveError}</p></NoticeStrip>
			</div>
		{/if}
		<UnreadableRecordsNotice {...unreadable} />

		<div
			bind:this={recipeScrollElement}
			class="min-h-0 flex-1 overflow-x-hidden overflow-y-auto px-4 pt-4 @max-[16rem]/dashboard-main:flex-none @max-[16rem]/dashboard-main:overflow-visible @min-[52rem]/dashboard-main:px-8"
			style:padding-bottom="max(7rem, calc({Math.max(
				menuBarHeight,
				archiveBarHeight,
				undoBarHeight
			)}px + 2rem))"
		>
			{#if !recipes.length}
				<EmptyPlace title={m.menu_empty()} class="min-h-[60svh] content-center">
					<Button onclick={openAddRecipe}>{m.menu_add_recipe()}</Button>
				</EmptyPlace>
			{:else if displayedRecipes.length === 0}
				<p class="py-16 text-center text-base text-muted-foreground">
					{m.menu_no_recipes_match_query({ query: searchedQuery })}
				</p>
			{:else}
				<div
					bind:this={gridElement}
					class="grid grid-cols-[repeat(auto-fill,minmax(min(9rem,100%),1fr))] gap-x-4 gap-y-9 sm:grid-cols-[repeat(auto-fill,minmax(11rem,1fr))] sm:gap-x-8 sm:gap-y-12"
				>
					{#each displayedRecipes as recipe (recipe.id)}
						<RecipeMenuCard
							{recipe}
							selected={selectedRecipeIds.includes(recipe.id)}
							selecting={selecting || selectedRecipes.length > 0}
							onselect={openRecipe}
							onselectionchange={toggleRecipeSelection}
						/>
					{/each}
				</div>
			{/if}
			<div bind:this={loadMoreElement} class="h-10"></div>

			{#if archivedRecipes.length}
				<ArchivedRecipes
					bind:this={archive}
					bind:barHeight={archiveBarHeight}
					recipes={archivedRecipes}
					onpick={clearSelection}
					{onrestore}
					{onpermanentdelete}
				/>
			{/if}
		</div>
	</div>

	<SelectionBar
		bind:height={menuBarHeight}
		count={selectedRecipes.length}
		error={archiveError}
		onclear={clearSelection}
	>
		<Button
			variant="ghost"
			size="sm"
			disabled={archiveBusy}
			onclick={() => void archiveSelectedRecipes()}
		>
			{m.menu_archive_2()}
		</Button>
	</SelectionBar>
	<UndoArchiveBar
		bind:height={undoBarHeight}
		bind:undoButton
		count={undoable.length}
		onundo={() => void undoArchive()}
		onclose={() => (justArchivedIds = [])}
	/>
</section>

<MyMenuRecipeSheet
	bind:open={sheetOpen}
	recipe={selectedRecipe}
	{unfinished}
	{onkeep}
	onsaved={saveRecipeFromSheet}
	onarchive={ondelete && ((recipe) => void archiveRecipes([recipe]))}
	{onimporturl}
	{onupload}
/>
