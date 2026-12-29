<script lang="ts">
	import { untrack } from 'svelte';

	import type { UnfinishedRecipe } from '$lib/client/local/unfinished.js';
	import * as m from '$lib/paraglide/messages';
	import { errorText } from '$lib/readable-error';
	import { allGone } from '$lib/components/glide.js';
	import * as Dialog from '$lib/components/ui/dialog';
	import * as Sheet from '$lib/components/ui/sheet';
	import DeleteConfirmDialog from '$lib/components/delete-confirm-dialog.svelte';
	import { keyboardShortcut } from '$lib/actions/keyboard-shortcut';
	import { Dialog as DialogPrimitive } from 'bits-ui';
	import {
		defaultIngredients,
		defaultInstructions,
		instructionPositionDrafts as createInstructionPositionDrafts,
		numberText,
		optionalNumber,
		optionalWholeNumber,
		type DraftIngredient,
		type DraftInstruction
	} from '$lib/menu/recipe-editor-model';
	import RecipeEditorFooterActions from '$lib/components/menu/recipe-editor-footer-actions.svelte';
	import RecipeIdentityFields from '$lib/components/menu/recipe-identity-fields.svelte';
	import RecipeInstructionDragPreview from '$lib/components/menu/recipe-instruction-drag-preview.svelte';
	import RecipeIngredientsEditor from '$lib/components/menu/recipe-ingredients-editor.svelte';
	import RecipeInstructionsEditor from '$lib/components/menu/recipe-instructions-editor.svelte';
	import RecipeLinkField from '$lib/components/menu/recipe-link-field.svelte';
	import { Input } from '$lib/components/ui/input';
	import type { PictureChoice, RecipeInstructionItem, RecipeMenuItem } from '$lib/menu/menu-types';

	let {
		open = $bindable(false),
		recipe,
		unfinished = null,
		onkeep,
		onsaved,
		onarchive,
		onimporturl,
		onupload
	}: {
		open?: boolean;
		recipe: RecipeMenuItem | null;
		/** What someone had typed for `recipe` when they left. The sheet starts with it, once. */
		unfinished?: UnfinishedRecipe | null;
		/** Stores what is typed, for someone who leaves to look at the plans. */
		onkeep?: (unfinished: UnfinishedRecipe) => Promise<void>;
		/** Stores the recipe. A photo that is still being prepared follows the save (`picture`). */
		onsaved?: (recipe: RecipeMenuItem, picture: PictureChoice) => void | Promise<void>;
		/** Archives the recipe. The sheet has closed by then, so the menu says how it went. */
		onarchive?: (recipe: RecipeMenuItem) => void;
		onimporturl?: (url: string) => Promise<RecipeMenuItem>;
		/** Stores a photo and returns the value a recipe keeps for it. */
		onupload?: (file: File) => Promise<string>;
	} = $props();

	let picture = $state.raw<PictureChoice>('unchanged');
	const chooseImage = (next: string) => {
		image = next;
		picture = 'chosen';
	};

	/** Stores a photo for the recipe being edited. Undefined when it is no longer the picture chosen. */
	const uploadPicture = $derived(
		onupload &&
			(async (file: File): Promise<string | undefined> => {
				const before = picture;
				const photo = { file, address: onupload(file) };
				picture = photo;
				try {
					const address = await photo.address;
					return picture === photo ? address : undefined;
				} catch (error) {
					if (picture !== photo) return;
					picture = before;
					throw error;
				}
			})
	);

	let editingRecipeId = $state<string | null>(null);
	let importedCandidate = $state<RecipeMenuItem['importedCandidate']>();
	let title = $state('');
	let sourceUrl = $state('');
	let sourceSiteName = $state('');
	let sourceAuthorName = $state('');
	let sourcePublisherName = $state('');
	let sourceIsBasedOnUrl = $state('');
	let description = $state('');
	let image = $state('');
	let prepTimeMinutes = $state('');
	let cookTimeMinutes = $state('');
	let recipeYield = $state('');
	let ingredients = $state<DraftIngredient[]>([]);
	let instructions = $state<DraftInstruction[]>([]);
	let instructionPositionDrafts = $state<Record<string, string>>({});
	let instructionListElement = $state<HTMLElement>();
	let draggedInstruction = $state<DraftInstruction | null>(null);
	let draggedInstructionPointerId = $state<number | null>(null);
	let instructionDragX = $state(0);
	let instructionDragY = $state(0);
	let instructionDragOffsetX = $state(0);
	let instructionDragOffsetY = $state(0);
	let instructionDragWidth = $state(0);
	let instructionDropIndex = $state(0);
	let archiveConfirmOpen = $state(false);
	let saveBusy = $state(false);
	let saveError = $state<string | null>(null);
	let importBusy = $state(false);
	let importError = $state<string | null>(null);
	let wasOpen = $state(false);
	let sheetHeroElement = $state<HTMLElement>();
	let sheetViewportHeight = $state(0);
	let sheetHeroHeight = $state(0);

	const sheetViewportGutter = 16;
	const sheetTopOffset = $derived(
		Math.max(sheetViewportGutter, (sheetViewportHeight - sheetHeroHeight) / 2)
	);
	const sheetLeadIn = $derived(Math.max(0, sheetTopOffset - sheetViewportGutter));
	const isDraftRecipe = $derived(Boolean(recipe?.id.startsWith('draft-recipe-')));
	/** A recipe that was never saved has nothing to archive. */
	const canArchive = $derived(Boolean(recipe && onarchive) && !isDraftRecipe);
	const sourceHeadingId = $props.id();
	const sourceUrlCanImport = $derived(
		Boolean(onimporturl && /^https?:\/\//i.test(sourceUrl.trim()))
	);

	const syncInstructionPositionDrafts = (nextInstructions: DraftInstruction[]) => {
		instructionPositionDrafts = createInstructionPositionDrafts(nextInstructions);
	};

	const syncRecipe = (nextRecipe: RecipeMenuItem | null) => {
		const nextInstructions = nextRecipe ? defaultInstructions(nextRecipe) : [];
		editingRecipeId = nextRecipe?.id ?? null;
		importedCandidate = nextRecipe?.importedCandidate;
		title = nextRecipe?.title ?? '';
		sourceUrl = nextRecipe?.sourceUrl ?? '';
		sourceSiteName = nextRecipe?.sourceSiteName ?? '';
		sourceAuthorName = nextRecipe?.sourceAuthorName ?? '';
		sourcePublisherName = nextRecipe?.sourcePublisherName ?? '';
		sourceIsBasedOnUrl = nextRecipe?.sourceIsBasedOnUrl ?? '';
		description = nextRecipe?.description ?? '';
		image = nextRecipe?.image ?? '';
		prepTimeMinutes = numberText(nextRecipe?.prepTimeMinutes);
		cookTimeMinutes = numberText(nextRecipe?.cookTimeMinutes);
		recipeYield = numberText(nextRecipe?.yield);
		ingredients = nextRecipe ? defaultIngredients(nextRecipe) : [];
		instructions = nextInstructions;
		syncInstructionPositionDrafts(nextInstructions);
	};

	const sortedInstructions = $derived(
		instructions.toSorted((left, right) => left.position - right.position)
	);
	const visibleInstructions = $derived.by(() => {
		const dragged = draggedInstruction;
		return dragged
			? sortedInstructions.filter((instruction) => instruction.draftId !== dragged.draftId)
			: sortedInstructions;
	});

	/** Everything someone can change here, to tell whether they did. */
	const written = (): string =>
		JSON.stringify([
			title,
			sourceUrl,
			sourceSiteName,
			sourceAuthorName,
			sourcePublisherName,
			sourceIsBasedOnUrl,
			description,
			prepTimeMinutes,
			cookTimeMinutes,
			recipeYield,
			ingredients,
			instructions
		]);
	let writtenAtStart = '';
	let returning = untrack(() => unfinished);

	const startEditing = () => {
		picture = 'unchanged';
		syncRecipe(recipe);
		writtenAtStart = untrack(written);
		if (!returning || returning.recipe.id !== recipe?.id) return;
		syncRecipe(returning.recipe);
		({ picture } = returning);
	};

	$effect(() => {
		if (recipe?.id !== editingRecipeId) startEditing();
	});

	$effect(() => {
		if (open !== wasOpen) startEditing();
		wasOpen = open;
	});

	// A photo from an earlier save can reach the recipe while it is open again.
	$effect(() => {
		if (picture === 'unchanged') image = recipe?.image ?? '';
	});

	$effect(() => {
		if (open) return;
		returning = null;
		archiveConfirmOpen = false;
		saveBusy = false;
		saveError = null;
		importBusy = false;
		importError = null;
		draggedInstruction = null;
		draggedInstructionPointerId = null;
		window.removeEventListener('pointermove', moveInstructionDrag);
		window.removeEventListener('pointerup', stopInstructionDrag);
		window.removeEventListener('pointercancel', stopInstructionDrag);
	});

	$effect(() => {
		const element = sheetHeroElement;
		if (!open || !element) return;

		const updateSheetMetrics = () => {
			sheetViewportHeight = window.visualViewport?.height ?? window.innerHeight;
			sheetHeroHeight = element.offsetHeight;
		};
		const observer = new ResizeObserver(updateSheetMetrics);
		observer.observe(element);
		updateSheetMetrics();
		window.visualViewport?.addEventListener('resize', updateSheetMetrics);
		window.addEventListener('resize', updateSheetMetrics);

		return () => {
			observer.disconnect();
			window.visualViewport?.removeEventListener('resize', updateSheetMetrics);
			window.removeEventListener('resize', updateSheetMetrics);
		};
	});

	const updateIngredientAmount = (draftId: string, amount: string) => {
		ingredients = ingredients.map((ingredient) =>
			ingredient.draftId === draftId ? { ...ingredient, amount } : ingredient
		);
	};

	const updateIngredientUnit = (draftId: string, unit: string, unitId?: string) => {
		ingredients = ingredients.map((ingredient) =>
			ingredient.draftId === draftId ? { ...ingredient, unit, unitId } : ingredient
		);
	};

	const updateIngredientItem = (draftId: string, item: string, foodId?: string) => {
		ingredients = ingredients.map((ingredient) =>
			ingredient.draftId === draftId ? { ...ingredient, item, foodId } : ingredient
		);
	};

	const addIngredient = () => {
		ingredients = [
			...ingredients,
			{ draftId: crypto.randomUUID(), amount: '', unit: '', item: '' }
		];
	};

	const removeIngredient = (draftId: string) => {
		ingredients = ingredients.filter((ingredient) => ingredient.draftId !== draftId);
		if (!ingredients.length)
			ingredients = [{ draftId: crypto.randomUUID(), amount: '', unit: '', item: '' }];
	};

	const updateInstructionText = (draftId: string, text: string) => {
		instructions = instructions.map((instruction) =>
			instruction.draftId === draftId ? { ...instruction, text } : instruction
		);
	};

	const updateInstructionPositionDraft = (draftId: string, value: string) => {
		instructionPositionDrafts = {
			...instructionPositionDrafts,
			[draftId]: value.replace(/\D/g, '')
		};
	};

	const commitInstructionPosition = (draftId: string) => {
		const index = sortedInstructions.findIndex((instruction) => instruction.draftId === draftId);
		if (index < 0) return;
		const draft = instructionPositionDrafts[draftId] ?? '';
		const parsedPosition = Number(draft);
		if (!Number.isFinite(parsedPosition) || parsedPosition < 1) {
			syncInstructionPositionDrafts(instructions);
			return;
		}
		reorderInstructions(draftId, Math.round(parsedPosition) - 1);
	};

	const stepInstructionPositionDraft = (draftId: string, direction: -1 | 1) => {
		const instruction = instructions.find((item) => item.draftId === draftId);
		if (!instruction) return;
		const draftPosition = Number(instructionPositionDrafts[draftId] ?? instruction.position);
		const position = Number.isFinite(draftPosition) ? draftPosition : instruction.position;
		const nextPosition = Math.min(
			instructions.length,
			Math.max(1, Math.round(position) + direction)
		);
		instructionPositionDrafts = { ...instructionPositionDrafts, [draftId]: String(nextPosition) };
	};

	const handleInstructionPositionKeydown = (draftId: string, event: KeyboardEvent) => {
		if (event.key === 'Enter') {
			event.preventDefault();
			commitInstructionPosition(draftId);
			(event.currentTarget as HTMLInputElement).blur();
		}
		if (event.key === 'Escape') {
			syncInstructionPositionDrafts(instructions);
			(event.currentTarget as HTMLInputElement).blur();
		}
		if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
			event.preventDefault();
			stepInstructionPositionDraft(draftId, event.key === 'ArrowUp' ? -1 : 1);
		}
	};

	const reorderInstructions = (draftId: string, nextIndex: number) => {
		const current = sortedInstructions.find((instruction) => instruction.draftId === draftId);
		if (!current) return;
		const remaining = sortedInstructions.filter((instruction) => instruction.draftId !== draftId);
		remaining.splice(Math.max(0, Math.min(nextIndex, remaining.length)), 0, current);
		const nextInstructions = remaining.map((instruction, index) => ({
			...instruction,
			position: index + 1
		}));
		instructions = nextInstructions;
		syncInstructionPositionDrafts(nextInstructions);
	};

	const swapInstructionPosition = (draftId: string, direction: -1 | 1) => {
		const index = sortedInstructions.findIndex((instruction) => instruction.draftId === draftId);
		if (index < 0) return;
		reorderInstructions(draftId, index + direction);
	};

	const addInstruction = () => {
		const nextPosition =
			Math.max(0, ...instructions.map((instruction) => instruction.position)) + 1;
		const nextInstructions = [
			...instructions,
			{ draftId: crypto.randomUUID(), position: nextPosition, text: '' }
		];
		instructions = nextInstructions;
		syncInstructionPositionDrafts(nextInstructions);
	};

	const removeInstruction = (draftId: string) => {
		const nextInstructions = instructions.filter((instruction) => instruction.draftId !== draftId);
		instructions = nextInstructions.length
			? nextInstructions.map((instruction, index) => ({ ...instruction, position: index + 1 }))
			: [{ draftId: crypto.randomUUID(), position: 1, text: '' }];
		syncInstructionPositionDrafts(instructions);
	};

	const instructionRows = (): HTMLElement[] =>
		Array.from(
			instructionListElement?.querySelectorAll<HTMLElement>('[data-instruction-row]') ?? []
		);

	const instructionDropIndexFromPointer = (clientY: number): number => {
		let index = 0;
		for (const row of instructionRows()) {
			const rect = row.getBoundingClientRect();
			if (clientY < rect.top + rect.height / 2) return index;
			index += 1;
		}
		return index;
	};

	const stopInstructionDrag = (event: PointerEvent) => {
		if (draggedInstructionPointerId !== event.pointerId) return;
		if (draggedInstruction) reorderInstructions(draggedInstruction.draftId, instructionDropIndex);
		draggedInstruction = null;
		draggedInstructionPointerId = null;
		window.removeEventListener('pointermove', moveInstructionDrag);
		window.removeEventListener('pointerup', stopInstructionDrag);
		window.removeEventListener('pointercancel', stopInstructionDrag);
	};

	const moveInstructionDrag = (event: PointerEvent) => {
		if (draggedInstructionPointerId !== event.pointerId) return;
		instructionDragX = event.clientX;
		instructionDragY = event.clientY;
		instructionDropIndex = instructionDropIndexFromPointer(event.clientY);
	};

	const startInstructionDrag = (instruction: DraftInstruction, event: PointerEvent) => {
		if (event.pointerType === 'mouse' && event.button !== 0) return;
		const row = (event.currentTarget as HTMLElement).closest<HTMLElement>('[data-instruction-row]');
		const rect = row?.getBoundingClientRect();
		event.preventDefault();
		draggedInstruction = instruction;
		draggedInstructionPointerId = event.pointerId;
		instructionDragX = event.clientX;
		instructionDragY = event.clientY;
		instructionDragOffsetX = rect ? event.clientX - rect.left : 0;
		instructionDragOffsetY = rect ? event.clientY - rect.top : 0;
		instructionDragWidth = rect?.width ?? 0;
		instructionDropIndex = sortedInstructions.findIndex(
			(item) => item.draftId === instruction.draftId
		);
		window.addEventListener('pointermove', moveInstructionDrag);
		window.addEventListener('pointerup', stopInstructionDrag);
		window.addEventListener('pointercancel', stopInstructionDrag);
	};

	const savedInstructions = (): RecipeInstructionItem[] =>
		instructions
			.map(({ id, position, text }) => ({ id, position, text: text.trim() }))
			.filter((instruction) => instruction.text)
			.toSorted((left, right) => left.position - right.position)
			.map((instruction, index) => ({ ...instruction, position: index + 1 }));

	const importSourceUrl = async () => {
		if (!recipe || !onimporturl || !sourceUrlCanImport || importBusy) return;
		importBusy = true;
		importError = null;
		try {
			const importedRecipe = await onimporturl(sourceUrl.trim());
			syncRecipe({ ...recipe, ...importedRecipe, id: recipe.id });
			// An import without a picture leaves a photo that is still being prepared.
			if (importedRecipe.image || picture === 'unchanged') picture = 'chosen';
		} catch (error) {
			importError = errorText(error, m.menu_recipe_not_imported());
		} finally {
			importBusy = false;
		}
	};

	/** `original` with everything that was changed here. */
	const edited = (original: RecipeMenuItem): RecipeMenuItem => {
		const savedIngredients = ingredients
			.map(({ id, amount, unit, item, unitId, foodId }) => ({
				id,
				amount: amount.trim(),
				unit: unit?.trim() || undefined,
				item: item.trim(),
				unitId,
				foodId
			}))
			.filter((ingredient) => ingredient.amount || ingredient.unit || ingredient.item);
		return {
			...original,
			importedCandidate,
			title: title.trim() || original.title,
			sourceUrl: sourceUrl.trim() || undefined,
			sourceSiteName: sourceSiteName.trim() || undefined,
			sourceAuthorName: sourceAuthorName.trim() || undefined,
			sourcePublisherName: sourcePublisherName.trim() || undefined,
			sourceIsBasedOnUrl: sourceIsBasedOnUrl.trim() || undefined,
			description: description.trim(),
			image: image.trim() || undefined,
			prepTimeMinutes: optionalNumber(prepTimeMinutes),
			cookTimeMinutes: optionalNumber(cookTimeMinutes),
			totalTimeMinutes: undefined,
			yield: optionalWholeNumber(recipeYield),
			ingredients: savedIngredients,
			ingredientCount: savedIngredients.length,
			instructions: savedInstructions()
		};
	};

	/** Keeps what is typed here for when someone comes back from the plans. */
	const keepRecipe = async (): Promise<boolean> => {
		if (!recipe || !onkeep) return true;
		saveError = null;
		await allGone();
		// The device already stores a photo while it prepares it, so only its address has to follow.
		// One that can't be used leaves the picture before it, as it does here.
		const photo =
			typeof picture === 'string' ? undefined : await picture.address.catch(() => undefined);
		const current = edited(recipe);
		try {
			await onkeep(
				$state.snapshot({
					recipe: photo ? { ...current, image: photo } : current,
					picture: picture === 'unchanged' ? picture : 'chosen'
				}) as UnfinishedRecipe
			);
			return true;
		} catch (error) {
			saveError = errorText(error, m.menu_recipe_not_saved());
			return false;
		}
	};

	const saveRecipe = async (event?: SubmitEvent) => {
		event?.preventDefault();
		if (!recipe || saveBusy) return;
		saveBusy = true;
		saveError = null;
		await allGone();
		try {
			await onsaved?.(edited(recipe), picture);
			open = false;
		} catch (error) {
			saveError = errorText(error, m.menu_recipe_not_saved());
		} finally {
			saveBusy = false;
		}
	};

	const archiveRecipe = () => {
		if (!recipe || !onarchive) return;
		open = false;
		onarchive(recipe);
	};

	/** Archiving can be undone, unsaved changes can't. So it only asks when there are any. */
	const startArchive = async () => {
		await allGone();
		if (picture === 'unchanged' && written() === writtenAtStart) archiveRecipe();
		else archiveConfirmOpen = true;
	};
</script>

{#snippet linkField()}
	<RecipeLinkField
		bind:sourceUrl
		onleave={keepRecipe}
		canImport={Boolean(onimporturl)}
		ready={sourceUrlCanImport}
		busy={importBusy}
		error={importError}
		onimport={() => void importSourceUrl()}
	/>
{/snippet}

<Dialog.Root bind:open>
	<Dialog.Portal>
		<Dialog.Overlay />
		<Dialog.AfterOverlay {open}>
			<DialogPrimitive.Content
				class="fixed inset-0 z-50 w-full overflow-hidden bg-transparent p-0 outline-none"
			>
				<div
					use:keyboardShortcut={{
						target: 'window',
						bindings: [
							{
								id: 'delete-open-recipe',
								combo: { key: 'd', meta: false, ctrl: false, alt: false },
								handler: () => void startArchive(),
								when: () => open && canArchive && !archiveConfirmOpen
							}
						]
					}}
					class="contents"
				>
					{#if recipe}
						<Sheet.Frame
							leadIn={sheetLeadIn}
							closeLabel={m.menu_close_recipe()}
							onclose={() => (open = false)}
						>
							<form class="contents" onsubmit={saveRecipe}>
								<!-- Stays in place, so the close button never covers a row's own buttons. -->
								<div
									bind:this={sheetHeroElement}
									class="sticky top-0 z-20 bg-popover px-4 pt-6 pb-4 sm:rounded-t-surface sm:px-6"
								>
									<Dialog.Title class="text-2xl">
										{isDraftRecipe ? m.menu_add_recipe() : m.menu_edit_recipe()}
									</Dialog.Title>
								</div>

								<div class="grid gap-9 px-4 pt-2 pb-8 sm:px-6">
									{#if isDraftRecipe}{@render linkField()}{/if}

									<RecipeIdentityFields
										bind:title
										bind:description
										bind:image={() => image, chooseImage}
										bind:prepTimeMinutes
										bind:cookTimeMinutes
										bind:recipeYield
										onupload={uploadPicture}
									/>

									<RecipeIngredientsEditor
										{ingredients}
										{updateIngredientAmount}
										{updateIngredientUnit}
										{updateIngredientItem}
										{removeIngredient}
										{addIngredient}
									/>

									<RecipeInstructionsEditor
										bind:instructionListElement
										{visibleInstructions}
										sortedInstructionCount={sortedInstructions.length}
										{draggedInstruction}
										{instructionDropIndex}
										{instructionPositionDrafts}
										{startInstructionDrag}
										{swapInstructionPosition}
										{updateInstructionPositionDraft}
										{commitInstructionPosition}
										{handleInstructionPositionKeydown}
										{updateInstructionText}
										{removeInstruction}
										{addInstruction}
									/>

									<section aria-labelledby={sourceHeadingId} class="grid gap-3">
										<h3 id={sourceHeadingId} class="text-lg">{m.menu_source()}</h3>
										{#if !isDraftRecipe}{@render linkField()}{/if}
										<div class="grid gap-3 sm:grid-cols-2">
											<label class="grid gap-1.5 text-sm font-semibold">
												{m.menu_source_site()}
												<Input bind:value={sourceSiteName} />
											</label>
											<label class="grid gap-1.5 text-sm font-semibold">
												{m.menu_author()}
												<Input bind:value={sourceAuthorName} />
											</label>
											<label class="grid gap-1.5 text-sm font-semibold">
												{m.menu_publisher()}
												<Input bind:value={sourcePublisherName} />
											</label>
											<label class="grid gap-1.5 text-sm font-semibold">
												{m.menu_based_on_url()}
												<Input bind:value={sourceIsBasedOnUrl} />
											</label>
										</div>
									</section>
								</div>
							</form>

							{#snippet footer()}
								<RecipeEditorFooterActions
									{canArchive}
									archiveRecipe={() => void startArchive()}
									saveRecipe={() => void saveRecipe()}
									{saveBusy}
									{saveError}
								/>
							{/snippet}
						</Sheet.Frame>
					{/if}
				</div>
			</DialogPrimitive.Content>
		</Dialog.AfterOverlay>
	</Dialog.Portal>
</Dialog.Root>

<RecipeInstructionDragPreview
	instruction={draggedInstruction}
	x={instructionDragX}
	y={instructionDragY}
	offsetX={instructionDragOffsetX}
	offsetY={instructionDragOffsetY}
	width={instructionDragWidth}
/>

<DeleteConfirmDialog
	bind:open={archiveConfirmOpen}
	title={m.menu_archive_this_recipe()}
	description={m.menu_archive_recipe_description()}
	confirmLabel={m.menu_archive_recipe()}
	cancelLabel={m.menu_keep_recipe()}
	onconfirm={archiveRecipe}
/>
