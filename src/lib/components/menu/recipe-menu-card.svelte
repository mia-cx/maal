<script lang="ts">
	import type { MealFeedbackVerdict } from '$lib/domain/meal-feedback';
	import { Checkbox } from '$lib/components/ui/checkbox';
	import ReinstatedBadge from '$lib/components/reinstated-badge.svelte';
	import * as Card from '$lib/components/ui/card';
	import { cn } from '$lib/utils';
	import MessageSquareTextIcon from '@lucide/svelte/icons/message-square-text';
	import RepeatIcon from '@lucide/svelte/icons/repeat';
	import StarIcon from '@lucide/svelte/icons/star';
	import TimerIcon from '@lucide/svelte/icons/timer';
	import {
		applianceLabel,
		formatDate,
		menuLoadAccentClasses,
		recipeMentalLoad,
		recipePrimaryMetadata,
		recipeReviewCount,
		verdictToneClasses
	} from './menu-format';
	import type { RecipeMenuItem } from '$lib/menu/menu-types';
	import { createRecipePicture } from '$lib/components/recipe-picture.svelte';

	let {
		recipe,
		selected = false,
		onselect,
		onselectionchange
	}: {
		recipe: RecipeMenuItem;
		selected?: boolean;
		onselect?: (recipe: RecipeMenuItem) => void;
		onselectionchange?: (recipe: RecipeMenuItem, selected: boolean, range: boolean) => void;
	} = $props();

	let rangeSelection = false;
	const mealFeedbackVerdictLabels: Record<MealFeedbackVerdict, string> = {
		repeat: 'Worth repeating',
		neutral: 'Indifferent',
		avoid: 'Never again'
	};

	const primaryMetadata = $derived(recipePrimaryMetadata(recipe));
	const totalReviews = $derived(recipeReviewCount(recipe));
	const mealLoad = $derived(recipeMentalLoad(recipe));
	const reviewToneClass = $derived(
		recipe.latestVerdict ? verdictToneClasses[recipe.latestVerdict] : 'text-muted-foreground'
	);
	const supportingTags = $derived([
		...recipe.appliances.slice(0, 2).map(applianceLabel),
		...(recipe.dietTags?.slice(0, 2) ?? [])
	]);

	const picture = createRecipePicture(() => recipe.image);
	const selectRecipe = () => onselect?.(recipe);
</script>

<Card.Root
	size="sm"
	class={cn(
		"group relative h-full min-w-0 gap-0 overflow-hidden bg-card/50 py-0 text-left shadow-sm ring-1 ring-border/70 transition-colors after:absolute after:inset-y-0 after:left-0 after:w-1 after:content-[''] hover:ring-foreground/25 data-[size=sm]:py-0",
		selected ? 'ring-primary/70' : '',
		menuLoadAccentClasses[mealLoad]
	)}
>
	<Checkbox
		class="absolute top-3 left-3 z-10 border-black bg-white text-white opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100 dark:border-white dark:bg-black dark:text-black data-checked:border-black data-checked:bg-black data-checked:text-white data-checked:opacity-100 dark:data-checked:border-white dark:data-checked:bg-white dark:data-checked:text-black"
		checked={selected}
		aria-label={`Select ${recipe.title}`}
		onpointerdown={(event) => (rangeSelection = event.shiftKey)}
		onkeydown={(event) => {
			if (event.key === ' ' || event.key === 'Enter') rangeSelection = event.shiftKey;
		}}
		onCheckedChange={(checked) => {
			onselectionchange?.(recipe, checked, rangeSelection);
			rangeSelection = false;
		}}
	/>

	<button
		type="button"
		aria-label={`Open ${recipe.title}`}
		class="flex h-full w-full min-w-0 appearance-none flex-col items-stretch justify-start rounded-[inherit] border-0 bg-transparent p-0 text-left text-inherit -outline-offset-2!"
		onclick={selectRecipe}
	>
		{#if picture.src}
			<img
				src={picture.src}
				alt=""
				loading="lazy"
				class="aspect-[2/1] w-full object-cover"
				onerror={picture.fail}
			/>
		{/if}

		<Card.Header class="space-y-1.5 p-3 pb-2 pl-4">
			<div class="flex items-start gap-3">
				<div class="min-w-0 flex-1">
					<Card.Title class="line-clamp-2 text-sm leading-tight font-semibold">
						{recipe.title}
					</Card.Title>
					{#if recipe.sourceSiteName}
						<p class="mt-1 truncate text-xs text-muted-foreground">
							{recipe.sourceSiteName}{recipe.sourceAuthorName
								? ` · ${recipe.sourceAuthorName}`
								: ''}
						</p>
					{/if}
				</div>
				{#if recipe.reinstated}<ReinstatedBadge />{/if}
				{#if recipe.latestVerdict}
					<div class={cn('flex shrink-0 items-center gap-1 text-xs font-medium', reviewToneClass)}>
						<StarIcon class="size-3.5" />
						<span class="sr-only">{mealFeedbackVerdictLabels[recipe.latestVerdict]}</span>
					</div>
				{/if}
			</div>
			<p class="line-clamp-2 text-xs leading-5 text-muted-foreground">{recipe.description}</p>
		</Card.Header>

		<Card.Content class="space-y-2.5 p-3 pt-0 pl-4">
			<div
				class="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[0.6875rem] leading-tight text-muted-foreground"
			>
				{#each primaryMetadata as item, index (item)}
					{#if index > 0}<span aria-hidden="true" class="text-muted-foreground/60">•</span>{/if}
					<span class="inline-flex min-w-0 items-center gap-1 first:tabular-nums">
						{#if index === 0}<TimerIcon class="size-3 shrink-0" />{/if}
						<span>{item}</span>
					</span>
				{/each}
			</div>

			<div
				class="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs text-muted-foreground"
			>
				<span class="inline-flex items-center gap-1">
					<RepeatIcon class="size-3.5" />
					<strong class="font-medium text-foreground">{recipe.timesCooked}</strong> cooked
				</span>
				<span aria-hidden="true" class="text-muted-foreground/60">•</span>
				<span
					><strong class="font-medium text-foreground">{recipe.plannedCount}</strong> planned</span
				>
				<span aria-hidden="true" class="text-muted-foreground/60">•</span>
				<span class="inline-flex items-center gap-1">
					<MessageSquareTextIcon class="size-3.5" />
					<strong class="font-medium text-foreground">{totalReviews}</strong> reviews
				</span>
				{#if recipe.lastCookedAt}
					<span aria-hidden="true" class="text-muted-foreground/60">•</span>
					<span>{formatDate(recipe.lastCookedAt)}</span>
				{/if}
			</div>

			{#if supportingTags.length}
				<p class="line-clamp-1 text-[0.6875rem] text-muted-foreground">
					{supportingTags.join(' · ')}
				</p>
			{/if}
		</Card.Content>
	</button>
</Card.Root>
