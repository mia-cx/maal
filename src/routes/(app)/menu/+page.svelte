<script lang="ts">
	import { liveQuery } from 'dexie';
	import { Schema } from 'effect';
	import { onMount } from 'svelte';

	import {
		createRecipeFromEditor,
		deleteRecipe,
		permanentlyDeleteRecipe,
		readRecipeLibrary,
		restoreRecipe,
		updateRecipeFromEditor,
		type RecipeCommandContext
	} from '$lib/client/recipes/index.js';
	import { liveRecipeStatistics, type RecipeStatistics } from '$lib/client/recipes/statistics.js';
	import { confirmUrlImport, fetchRecipeUrlCandidate } from '$lib/client/recipes/url-import.js';
	import { getBrowserDatabase } from '$lib/client/local/browser.js';
	import { pictureErrorMessage, savePicture } from '$lib/client/pictures/store.js';
	import { saveWithPicture } from '$lib/client/recipes/save-with-picture.js';
	import { dismissReinstatement, readReinstatedIds } from '$lib/client/sync/reinstatements.js';
	import type { MaalDatabase } from '$lib/client/local/database.js';
	import { DomainIdSchema } from '$lib/domain/contracts/primitives.js';
	import type { RecipeAggregate } from '$lib/domain/recipes/schema.js';
	import { MyMenuDashboard, type RecipeMenuItem } from '$lib/components/menu/index.js';
	import {
		importedCandidateToMenuItem,
		recipeAggregateToMenuItem,
		recipeMenuItemToEditorPatch
	} from '$lib/menu/recipe-local-adapter.js';
	import type { PictureChoice } from '$lib/menu/menu-types.js';
	import { bindIngredientCatalog } from '$lib/stores/ingredient-catalog.js';

	let database = $state<MaalDatabase | null>(null);
	$effect(() => (database ? bindIngredientCatalog(database) : undefined));
	let library = $state.raw<{
		recipes: RecipeAggregate[];
		archivedRecipes: RecipeAggregate[];
		unreadableIds: string[];
		reinstatedIds: ReadonlySet<string>;
	}>({
		recipes: [],
		archivedRecipes: [],
		unreadableIds: [],
		reinstatedIds: new Set()
	});
	let statistics = $state.raw<RecipeStatistics>({
		byRecipeId: new Map(),
		unreadable: { meals: [], checkIns: [], recipes: [] }
	});
	let activeOwnerUserId = $state<string | null>(null);
	let loadError = $state<string | null>(null);
	// Only a successful statistics emission may clear its error, not library updates.
	let statisticsError = $state<string | null>(null);
	const visibleError = $derived(loadError ?? statisticsError);
	/** Why a photo did not reach its recipe, which was saved before the photo was ready. */
	let pictureError = $state<string | null>(null);

	const toMenuItem = (recipe: RecipeAggregate) => ({
		...recipeAggregateToMenuItem(recipe, statistics.byRecipeId.get(recipe.id)),
		reinstated: library.reinstatedIds.has(recipe.id)
	});
	const recipes = $derived(library.recipes.map(toMenuItem));
	const archivedRecipes = $derived(library.archivedRecipes.map(toMenuItem));
	// Damaged meals and check-ins are missing from the counters on the cards.
	const unreadable = $derived({
		recipes: new Set([...library.unreadableIds, ...statistics.unreadable.recipes]).size,
		meals: statistics.unreadable.meals.length,
		checkIns: statistics.unreadable.checkIns.length
	});

	const commandContext = async (): Promise<RecipeCommandContext> => {
		if (!database || !activeOwnerUserId) throw new Error('Choose a local profile first.');
		const activeProfileId = (await database.uiState.get('activeProfileId'))?.value;
		if (typeof activeProfileId !== 'string') throw new Error('Choose a local profile first.');
		const slot = await database.authSlots.where('profileId').equals(activeProfileId).first();
		const device = await database.meta.get('deviceId');
		return {
			authSlotId: slot?.authSlotId ?? `signed-out:${activeProfileId}`,
			ownerUserId: activeOwnerUserId,
			originDeviceId: Schema.decodeUnknownSync(DomainIdSchema)(device?.value)
		};
	};

	const saveRecipe = async (recipe: RecipeMenuItem, picture: PictureChoice) => {
		if (!database) throw new Error('Local recipe storage is still opening.');
		const opened = database;
		const context = await commandContext();
		const write = (): Promise<RecipeAggregate> => {
			if (recipe.importedCandidate) {
				return confirmUrlImport(opened, context, recipe.importedCandidate, recipe);
			}
			const patch = recipeMenuItemToEditorPatch(recipe);
			if (recipe.id.startsWith('draft-recipe-')) {
				return createRecipeFromEditor(opened, context, patch);
			}
			const { imageUrl, ...rest } = patch;
			// The editor can be behind on a picture nobody touched in it.
			return updateRecipeFromEditor(
				opened,
				context,
				recipe.id,
				picture === 'unchanged' ? rest : { ...rest, imageUrl }
			);
		};
		pictureError = null;
		await saveWithPicture(database, context, {
			recipeId: recipe.id,
			picture,
			save: async () => ({ recipe: await write() }),
			onfailed: (cause) => (pictureError = pictureErrorMessage(cause))
		});
	};

	const importRecipeFromUrl = async (url: string): Promise<RecipeMenuItem> => {
		if (!database) throw new Error('Local recipe storage is still opening.');
		const candidate = await fetchRecipeUrlCandidate(database, url);
		return importedCandidateToMenuItem(candidate, `draft-recipe-${crypto.randomUUID()}`);
	};

	const uploadPicture = async (file: File): Promise<string> => {
		if (!database || !activeOwnerUserId) throw new Error('Choose a local profile first.');
		return savePicture(database, file, activeOwnerUserId);
	};

	const deleteLocalRecipe = async (recipe: RecipeMenuItem) => {
		if (!database) throw new Error('Local recipe storage is still opening.');
		await deleteRecipe(database, await commandContext(), recipe.id);
	};

	const restoreLocalRecipe = async (recipe: RecipeMenuItem) => {
		if (!database) throw new Error('Local recipe storage is still opening.');
		await restoreRecipe(database, await commandContext(), recipe.id);
	};

	const permanentlyDeleteLocalRecipes = async (selected: RecipeMenuItem[]) => {
		if (!database) throw new Error('Local recipe storage is still opening.');
		const context = await commandContext();
		for (const recipe of selected) await permanentlyDeleteRecipe(database, context, recipe.id);
	};

	onMount(() => {
		let cancelled = false;
		let subscription: { unsubscribe: () => void } | undefined;
		let statisticsSubscription: { unsubscribe: () => void } | undefined;

		void getBrowserDatabase()
			.then((opened) => {
				if (cancelled) {
					opened.close();
					return;
				}
				database = opened;
				subscription = liveQuery(async () => {
					const empty = {
						ownerUserId: null,
						recipes: [],
						archivedRecipes: [],
						unreadableIds: [],
						reinstatedIds: new Set<string>() as ReadonlySet<string>
					};
					const activeProfileId = (await opened.uiState.get('activeProfileId'))?.value;
					if (typeof activeProfileId !== 'string') return empty;
					const profile = await opened.profiles.get(activeProfileId);
					if (!profile) return empty;
					const [{ active, recoverable, unreadableIds }, reinstatedIds] = await Promise.all([
						readRecipeLibrary(opened, profile.workosUserId),
						readReinstatedIds(opened, 'recipe')
					]);
					return {
						ownerUserId: profile.workosUserId,
						recipes: active,
						archivedRecipes: recoverable,
						unreadableIds,
						reinstatedIds
					};
				}).subscribe({
					next: (next) => {
						activeOwnerUserId = next.ownerUserId;
						library = next;
						loadError = null;
					},
					error: () => {
						loadError = 'Your local recipe library could not be read.';
					}
				});
				// Separate from the library query so meal changes don't re-read every recipe.
				statisticsSubscription = liveRecipeStatistics(opened).subscribe({
					next: (next) => {
						statistics = next;
						statisticsError = null;
					},
					error: () => {
						statisticsError = 'Your local recipe library could not be read.';
					}
				});
			})
			.catch(() => {
				loadError = 'Your local recipe library could not be opened.';
			});

		return () => {
			cancelled = true;
			subscription?.unsubscribe();
			statisticsSubscription?.unsubscribe();
		};
	});
</script>

{#if visibleError}
	<div role="alert" class="grid gap-1 p-4 text-sm text-destructive">
		<p>{visibleError}</p>
		<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -->
		<a class="underline underline-offset-4" href="/recovery">Open local recovery</a>
	</div>
{/if}
{#if pictureError}
	<p role="alert" class="p-4 text-sm text-destructive">{pictureError}</p>
{/if}

<MyMenuDashboard
	{recipes}
	{archivedRecipes}
	{unreadable}
	onsave={saveRecipe}
	onimporturl={importRecipeFromUrl}
	onupload={uploadPicture}
	ondelete={deleteLocalRecipe}
	onrestore={restoreLocalRecipe}
	onpermanentdelete={permanentlyDeleteLocalRecipes}
	onopen={(recipe) => {
		if (database && recipe.reinstated) void dismissReinstatement(database, 'recipe', recipe.id);
	}}
/>
