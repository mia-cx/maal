<script lang="ts">
	import { tick } from 'svelte';
	import * as m from '$lib/paraglide/messages';
	import LinkIcon from '@lucide/svelte/icons/link';
	import PlusIcon from '@lucide/svelte/icons/plus';
	import LockedSetting from '$lib/components/billing/locked-setting.svelte';
	import { needsPlan, useActivePlan } from '$lib/components/billing/plan-context.js';
	import * as Dialog from '$lib/components/ui/dialog';
	import { Input } from '$lib/components/ui/input';
	import type { RecipeMenuItem } from '$lib/components/menu';
	import { rankRecipesByRelevance } from '$lib/menu/recipe-ranking.js';
	import MealPlate from './meal-plate.svelte';
	import { formatMinutes } from './meal-time';

	type PickerOption =
		| { id: string; type: 'existing'; recipe: RecipeMenuItem }
		| { id: string; type: 'new'; title: string }
		| { id: string; type: 'url'; url: string };

	let {
		open = $bindable(false),
		recipes,
		showExistingRecipes,
		busy = false,
		error,
		onexisting,
		onnewrecipe,
		onurl,
		query = $bindable(''),
		onleave
	}: {
		open?: boolean;
		/** Null until they are read. The list then stays empty, and says nothing about them. */
		recipes: readonly RecipeMenuItem[] | null;
		showExistingRecipes?: boolean;
		busy?: boolean;
		error?: string | null;
		/** The parent closes the dialog once the meal is saved. After a failure it stays, with `error`. */
		onexisting?: (recipe: RecipeMenuItem) => void;
		onnewrecipe?: (title: string) => void;
		onurl?: (url: string) => void;
		/** What is typed. It empties when the dialog closes. */
		query?: string;
		/** Keeps the search while someone looks at the plans. See `LockedSetting`. */
		onleave?: () => Promise<boolean>;
	} = $props();

	const listId = $props.id();
	const optionId = (index: number) => `${listId}-${index}`;
	let activeIndex = $state(0);
	let activeQuery = $state('');

	const normalizedQuery = $derived(query.trim());
	const isUrl = $derived(/^https?:\/\//i.test(normalizedQuery));
	const activePlan = useActivePlan();
	const linkNeedsPlan = $derived(isUrl && needsPlan(activePlan()));
	const normalizedSearch = $derived(normalizedQuery.toLowerCase());
	const showExistingRecipeOptions = $derived(showExistingRecipes ?? true);

	const matches = $derived(
		showExistingRecipeOptions
			? rankRecipesByRelevance(recipes ?? [], normalizedSearch).slice(0, 10)
			: []
	);

	const options = $derived.by((): PickerOption[] => {
		if (linkNeedsPlan) return [];
		if (isUrl) return [{ id: 'url-import', type: 'url', url: normalizedQuery }];
		// A new recipe goes below the ones that match. Alone, it would move down, and Enter would add
		// a recipe that someone may have already.
		if (!recipes) return [];
		return [
			...matches.map((recipe) => ({
				id: `recipe-${recipe.id}`,
				type: 'existing' as const,
				recipe
			})),
			...(normalizedQuery
				? [{ id: 'new-recipe', type: 'new' as const, title: normalizedQuery }]
				: [])
		];
	});

	const reset = () => {
		query = '';
		activeIndex = 0;
		activeQuery = '';
	};

	const createNewRecipe = (title = normalizedQuery) => {
		if (!title || isUrl) return;
		onnewrecipe?.(title);
	};

	const importUrl = (url = normalizedQuery) => {
		if (!/^https?:\/\//i.test(url)) return;
		onurl?.(url);
	};

	const chooseOption = (option: PickerOption | undefined) => {
		if (!option || busy) return;
		if (option.type === 'existing') {
			onexisting?.(option.recipe);
			return;
		}
		if (option.type === 'new') {
			createNewRecipe(option.title);
			return;
		}
		importUrl(option.url);
	};

	const activateByKey = async (index: number) => {
		activeIndex = Math.min(Math.max(index, 0), options.length - 1);
		await tick();
		document.getElementById(optionId(activeIndex))?.scrollIntoView({ block: 'nearest' });
	};

	const handleInputKeydown = (event: KeyboardEvent) => {
		if (event.isComposing || !options.length) return;
		if (event.key === 'ArrowDown') {
			event.preventDefault();
			void activateByKey(activeIndex + 1);
			return;
		}
		if (event.key === 'ArrowUp') {
			event.preventDefault();
			void activateByKey(activeIndex - 1);
			return;
		}
		if (event.key === 'Enter') {
			event.preventDefault();
			chooseOption(options[activeIndex]);
		}
	};

	$effect(() => {
		if (!open) {
			reset();
			return;
		}
		if (activeQuery !== normalizedQuery) {
			activeQuery = normalizedQuery;
			activeIndex = 0;
			return;
		}
		if (!options.length) {
			activeIndex = 0;
			return;
		}
		activeIndex = Math.min(Math.max(activeIndex, 0), options.length - 1);
	});
</script>

<Dialog.Root bind:open>
	<Dialog.Content class="gap-4 sm:max-w-lg">
		<Dialog.Title class="py-1.5">{m.app_add_meal()}</Dialog.Title>

		<Input
			bind:value={query}
			type={isUrl ? 'url' : 'text'}
			autocomplete="off"
			placeholder={m.app_recipe_name_or_https()}
			class={busy ? 'opacity-60' : undefined}
			readonly={busy}
			role="combobox"
			aria-autocomplete="list"
			aria-expanded={options.length > 0}
			aria-controls={options.length > 0 ? listId : undefined}
			aria-activedescendant={options.length > 0 ? optionId(activeIndex) : undefined}
			onkeydown={handleInputKeydown}
		/>

		<!-- One height for every search, so the dialog stays where it is while someone types. -->
		<div class="-mx-3 -mb-6 flex h-[min(25rem,55svh)] flex-col">
			<p
				class={[
					'shrink-0 px-3 pb-3 text-sm empty:hidden',
					error ? 'text-destructive' : 'text-muted-foreground'
				]}
				role={error ? 'alert' : 'status'}
			>
				{error ?? (busy ? m.app_working() : '')}
			</p>
			<div
				id={listId}
				class="min-h-0 flex-1 overflow-y-auto pb-3"
				role={options.length > 0 ? 'listbox' : undefined}
				aria-label={options.length > 0 ? m.app_recipe_options() : undefined}
			>
				{#each options as option, index (option.id)}
					<!-- The keyboard stays in the field above. It moves when the pointer does, not when the list scrolls under it. -->
					<button
						id={optionId(index)}
						type="button"
						tabindex="-1"
						role="option"
						aria-selected={activeIndex === index}
						class={[
							'flex min-h-16 w-full items-center gap-3 rounded-control px-3 py-1.5 text-left -outline-offset-2! disabled:text-muted-foreground',
							activeIndex === index && 'bg-field'
						]}
						disabled={busy}
						onpointermove={() => (activeIndex = index)}
						onclick={() => chooseOption(option)}
					>
						{#if option.type === 'existing'}
							{@const minutes = option.recipe.ownCookTimeMinutes ?? option.recipe.cookTimeMinutes}
							<MealPlate
								title={option.recipe.title}
								image={option.recipe.image}
								cookMinutes={minutes}
								class="w-12 shrink-0"
							/>
							<span class="grid min-w-0 leading-tight">
								<span class="font-display font-medium">{option.recipe.title}</span>
								{#if minutes}
									<span class="mt-0.5 text-sm text-muted-foreground tabular-nums">
										{formatMinutes(minutes)}
									</span>
								{/if}
							</span>
						{:else}
							<span class="grid size-12 shrink-0 place-items-center">
								{#if option.type === 'new'}
									<PlusIcon class="size-5" />
								{:else}
									<LinkIcon class="size-5" />
								{/if}
							</span>
							<span class="min-w-0 font-medium">
								{option.type === 'new'
									? m.app_new_recipe_title({ title: option.title })
									: m.app_import_recipe_from_url()}
							</span>
						{/if}
					</button>
				{:else}
					{#if linkNeedsPlan}
						<div class="px-3">
							<LockedSetting
								label={m.app_import_recipe_from_url()}
								locked
								plan={activePlan()}
								from="meal"
								small
								{onleave}
							>
								<!-- The option as it is with a plan, and room for the words below it. -->
								<div class="flex min-h-16 items-center gap-3 py-1.5 pb-11">
									<span class="grid size-12 shrink-0 place-items-center">
										<LinkIcon class="size-5" />
									</span>
									<span class="min-w-0 font-medium">{m.app_import_recipe_from_url()}</span>
								</div>
							</LockedSetting>
						</div>
					{:else if recipes}
						<p class="px-3 py-2 text-muted-foreground">{m.app_no_saved_recipes_match()}</p>
					{/if}
				{/each}
			</div>
		</div>
	</Dialog.Content>
</Dialog.Root>
