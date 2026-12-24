<script lang="ts">
	import * as m from '$lib/paraglide/messages';
	import PlusIcon from '@lucide/svelte/icons/plus';
	import { cn } from '$lib/utils.js';
	import MealDropSkeleton from './meal-drop-skeleton.svelte';
	import MealPlanCard from './meal-plan-card.svelte';
	import type {
		Meal,
		MealAddHandler,
		MealCardDensity,
		MealDropTarget,
		MealPickHandler,
		MealSelectHandler
	} from './schedule-types';

	let {
		meals,
		density = 'summary',
		showImages = false,
		cardClass,
		draggingMealId,
		draggedMeal,
		dropTarget,
		onaddmeal,
		onpick,
		onselect
	}: {
		meals: Meal[];
		density?: MealCardDensity;
		showImages?: boolean;
		cardClass?: string;
		draggingMealId?: string;
		draggedMeal?: Meal | null;
		dropTarget?: MealDropTarget | null;
		onaddmeal?: MealAddHandler;
		onpick?: MealPickHandler;
		onselect?: MealSelectHandler;
	} = $props();

	const cardDensity = $derived(showImages && density === 'title' ? 'summary' : density);
	const cardWidthClass = $derived(
		showImages ? 'w-60 shrink-0' : cardDensity === 'title' ? 'w-48 shrink-0' : 'w-56 shrink-0'
	);
	const poolHeightClass = $derived(
		showImages ? 'min-h-[5.5rem]' : cardDensity === 'title' ? 'min-h-[3.25rem]' : 'min-h-[4.75rem]'
	);
	const isDropHovered = $derived(dropTarget?.kind === 'pool');
	const previewIndex = $derived(dropTarget?.kind === 'pool' ? dropTarget.index : -1);
	const previewMeals = $derived(
		previewIndex >= 0 ? meals.filter((meal) => meal.id !== draggingMealId) : meals
	);
</script>

<section
	class={cn(
		'min-w-0 overflow-hidden bg-surface-subtle/75 transition-colors duration-[var(--duration-quick)]',
		isDropHovered && 'bg-surface-subtle ring-1 ring-[var(--brand-salmon)]/60 ring-inset'
	)}
>
	<div
		data-drag-secondary-scroll
		data-meal-drop-kind="pool"
		class={cn(
			'flex min-w-0 items-stretch gap-2.5 [scrollbar-width:none] overflow-x-auto px-3 py-2.5 md:px-4 [&::-webkit-scrollbar]:hidden',
			poolHeightClass
		)}
	>
		<button
			type="button"
			aria-label={m.plan_add_meal()}
			class={cn(
				'group/add flex shrink-0 items-center justify-center gap-1.5 rounded-xl border border-dashed border-border bg-background/70 text-xs font-semibold text-muted-foreground transition-[border-color,background-color,color,transform] duration-[var(--duration-quick)] hover:border-[var(--brand-salmon)] hover:bg-background hover:text-foreground active:scale-[0.98]',
				cardDensity === 'title' ? 'px-3 py-1.5' : 'flex-col px-4 py-2'
			)}
			onclick={() => onaddmeal?.()}
		>
			<PlusIcon
				class="size-4 text-[var(--brand-salmon)] transition-transform duration-[var(--duration-fast)] ease-[var(--ease-smooth-out)] group-hover/add:scale-110"
			/>
			<span class={cardDensity === 'title' ? 'sr-only' : ''}>{m.plan_meal()}</span>
		</button>

		{#if previewMeals.length === 0 && previewIndex < 0}
			<div class="flex min-w-0 items-center px-1.5 text-xs text-muted-foreground">
				<span>Drop meals here to decide their day later.</span>
			</div>
		{/if}

		{#each previewMeals as meal, index (meal.id)}
			{#if previewIndex === index}
				<MealDropSkeleton
					meal={draggedMeal}
					density={cardDensity}
					{showImages}
					imageLayout="side-compact"
					imageAspect="landscape"
					class={cn('h-full', cardWidthClass)}
				/>
			{/if}
			<MealPlanCard
				{meal}
				density={cardDensity}
				showImage={showImages}
				imageLayout="side-compact"
				imageAspect="landscape"
				hidden={previewIndex < 0 && meal.id === draggingMealId}
				{onpick}
				{onselect}
				class={cn('h-full min-h-0', cardWidthClass, cardClass)}
			/>
		{/each}
		{#if previewIndex >= previewMeals.length}
			<MealDropSkeleton
				meal={draggedMeal}
				density={cardDensity}
				{showImages}
				imageLayout="side-compact"
				imageAspect="landscape"
				class={cn('h-full', cardWidthClass)}
			/>
		{/if}
	</div>
</section>
