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
	import {
		liveRecipeStatistics,
		noRecipeStatistics,
		recallRecipeStatistics,
		rememberRecipeStatistics,
		type RecipeStatistics
	} from '$lib/client/recipes/statistics.js';
	import { confirmUrlImport, fetchRecipeUrlCandidate } from '$lib/client/recipes/url-import.js';
	import { getBrowserDatabase } from '$lib/client/local/browser.js';
	import { asLocalCommitError } from '$lib/client/local/commands.js';
	import { readOpenHousehold } from '$lib/client/local/open-household.js';
	import {
		forgetUnfinished,
		keepUnfinished,
		readUnfinished,
		type UnfinishedRecipe
	} from '$lib/client/local/unfinished.js';
	import { lostPhotoMessage, savePicture } from '$lib/client/pictures/store.js';
	import { saveWithPicture } from '$lib/client/recipes/save-with-picture.js';
	import { dismissReinstatement, readReinstatedIds } from '$lib/client/sync/reinstatements.js';
	import type { MaalDatabase } from '$lib/client/local/database.js';
	import { DomainIdSchema } from '$lib/domain/contracts/primitives.js';
	import type { RecipeAggregate } from '$lib/domain/recipes/schema.js';
	import { MyMenuDashboard, type RecipeMenuItem } from '$lib/components/menu/index.js';
	import OpeningPlace from '$lib/components/opening-place.svelte';
	import PageHeader from '$lib/components/page-header.svelte';
	import SignInPlace from '$lib/components/sign-in-place.svelte';
	import * as m from '$lib/paraglide/messages.js';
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
	/**
	 * First the numbers of the last visit, then the current ones. The menu sorts by them, so it waits
	 * for the current ones when this device remembers none.
	 */
	let statistics = $state.raw<RecipeStatistics | null>(null);
	/** Set by the first read, so an empty menu never shows while the recipes still open. */
	let libraryWasRead = $state(false);
	let activeOwnerUserId = $state<string | null>(null);
	let loadError = $state<string | null>(null);
	// Only a successful statistics emission may clear its error, not library updates.
	let statisticsError = $state<string | null>(null);
	const visibleError = $derived(loadError ?? statisticsError);
	let pictureError = $state<string | null>(null);
	/** A recipe someone left open to look at the plans. `undefined` until this device is asked. */
	let unfinished = $state.raw<UnfinishedRecipe | null>();
	const showsMenu = $derived(
		libraryWasRead && activeOwnerUserId !== null && statistics !== null && unfinished !== undefined
	);

	/** Whose menu this is. A recipe that is left open comes back for them only. */
	const unfinishedOwner = async (opened: MaalDatabase) => {
		const { profileId, householdId } = await readOpenHousehold(opened);
		return profileId && householdId ? { profileId, householdId } : null;
	};

	const keepRecipe = async (recipe: UnfinishedRecipe) => {
		const owner = database && (await unfinishedOwner(database));
		if (!database || !owner) throw new Error('Choose a local household first.');
		try {
			await keepUnfinished(database, owner, 'recipe', recipe);
		} catch (cause) {
			throw asLocalCommitError(cause, 'keep unfinished recipe');
		}
	};

	// Forgotten once the menu shows it, so it comes back only once.
	$effect(() => {
		if (!database || !showsMenu || !unfinished) return;
		const opened = database;
		unfinished = null;
		void unfinishedOwner(opened).then((owner) => {
			if (owner) return forgetUnfinished(opened, owner, 'recipe');
		});
	});

	const toMenuItem = (recipe: RecipeAggregate) => ({
		...recipeAggregateToMenuItem(recipe, statistics?.byRecipeId.get(recipe.id)),
		reinstated: library.reinstatedIds.has(recipe.id)
	});
	const recipes = $derived(library.recipes.map(toMenuItem));
	const archivedRecipes = $derived(library.archivedRecipes.map(toMenuItem));
	// Damaged meals and check-ins are missing from the counters on the cards.
	const unreadable = $derived({
		recipes: new Set([...library.unreadableIds, ...(statistics?.unreadable.recipes ?? [])]).size,
		meals: statistics?.unreadable.meals.length,
		checkIns: statistics?.unreadable.checkIns.length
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
		await saveWithPicture(database, {
			recipeId: recipe.id,
			picture,
			save: async () => ({ recipe: await write() }),
			onfailed: (cause) => (pictureError = lostPhotoMessage(recipe.title, cause))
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

	/** Separate from the library query so meal changes don't re-read every recipe. */
	const followStatistics = (opened: MaalDatabase) =>
		liveRecipeStatistics(opened).subscribe({
			next: (next) => {
				statistics = next;
				statisticsError = null;
				// Without them, as on a full device, the next visit counts first.
				void rememberRecipeStatistics(opened, next).catch(() => undefined);
			},
			error: () => {
				statistics ??= noRecipeStatistics;
				statisticsError = m.menu_not_read();
			}
		});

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
				void unfinishedOwner(opened)
					.then((owner) => owner && readUnfinished(opened, owner, 'recipe'))
					.catch(() => null)
					.then((left) => (unfinished = left));
				// Starts along with the recipes, so they don't wait for it.
				let recalled = recallRecipeStatistics(opened).catch(() => null);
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
						const isOtherOwner = libraryWasRead && activeOwnerUserId !== next.ownerUserId;
						activeOwnerUserId = next.ownerUserId;
						library = next;
						libraryWasRead = true;
						loadError = null;
						if (isOtherOwner) {
							statisticsSubscription?.unsubscribe();
							statisticsSubscription = undefined;
							statistics = null;
							recalled = recallRecipeStatistics(opened).catch(() => null);
						}
						if (statisticsSubscription) return;
						const recalling = recalled;
						void recalling.then((numbers) => {
							if (recalling === recalled) statistics ??= numbers;
						});
						// They read years of meals, which would hold up the recipes on a slow computer.
						statisticsSubscription = followStatistics(opened);
					},
					error: () => {
						loadError = m.menu_not_read();
					}
				});
			})
			.catch(() => {
				loadError = m.billing_local_data_unavailable();
			});

		return () => {
			cancelled = true;
			subscription?.unsubscribe();
			statisticsSubscription?.unsubscribe();
		};
	});
</script>

<svelte:head><title>{m.menu_my_menu_maal()}</title></svelte:head>

{#if !showsMenu && (!libraryWasRead || activeOwnerUserId)}
	<OpeningPlace error={visibleError} />
{:else if !activeOwnerUserId}
	<section class="flex h-full flex-col">
		<PageHeader title={m.app_my_menu()} />
		<div class="grid min-h-0 flex-1 place-items-center overflow-y-auto pb-20">
			<SignInPlace title={m.menu_sign_in_to_save()} database={database ?? undefined} />
		</div>
	</section>
{:else}
	<MyMenuDashboard
		{unfinished}
		onkeep={keepRecipe}
		error={visibleError}
		{pictureError}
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
{/if}
