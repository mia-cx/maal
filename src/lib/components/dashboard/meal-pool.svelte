<script lang="ts">
	import { Plus, CookingPot } from '@lucide/svelte';
	import * as m from '$lib/paraglide/messages';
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
	const cardWidthClass = $derived(cardDensity === 'title' ? 'w-44 shrink-0' : 'w-60 shrink-0');
	const previewIndex = $derived(dropTarget?.kind === 'pool' ? dropTarget.index : -1);
	const previewMeals = $derived(
		previewIndex >= 0 ? meals.filter((meal) => meal.id !== draggingMealId) : meals
	);
</script>

<section class="min-w-0 overflow-hidden">
	<div
		data-drag-secondary-scroll
		data-meal-drop-kind="pool"
		class="pool flex min-w-0 items-stretch gap-3 overflow-x-auto px-4 py-4 [scrollbar-width:thin]"
		class:over={previewIndex >= 0}
		class:compact={cardDensity === 'title'}
	>
		<div class="label">
			<strong><CookingPot size={20} /> {m.landing_pool()}</strong>
			{#if onaddmeal}<button
					type="button"
					aria-label={m.plan_add_meal()}
					onclick={() => onaddmeal?.()}
				>
					<Plus size={16} />{m.plan_add_meal()}
				</button>{/if}
		</div>
		{#if !meals.length && previewIndex < 0}
			<div class="empty">Drag meals here to save them for later</div>
		{/if}
		{#each previewMeals as meal, index (meal.id)}
			{#if previewIndex === index}
				<MealDropSkeleton
					meal={draggedMeal}
					density={cardDensity}
					{showImages}
					imageLayout="side-compact"
					imageAspect="landscape"
					class={cardWidthClass}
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
				class={cn('min-h-0', cardWidthClass, cardClass)}
			/>
		{/each}
		{#if previewIndex >= previewMeals.length}
			<MealDropSkeleton
				meal={draggedMeal}
				density={cardDensity}
				{showImages}
				imageLayout="side-compact"
				imageAspect="landscape"
				class={cardWidthClass}
			/>
		{/if}
	</div>
</section>

<style>
	.pool {
		font: 700 0.875rem var(--planner-font);
		min-height: 7.4rem;
	}
	.pool.over {
		background: var(--muted);
	}
	.label {
		flex: none;
		display: flex;
		flex-direction: column;
		gap: 0.4rem;
		justify-content: center;
		align-items: start;
		padding-inline: 0.35rem 0.75rem;
	}
	strong,
	button {
		display: inline-flex;
		align-items: center;
		gap: 0.4rem;
	}
	strong {
		font: 700 1rem var(--planner-heading);
		letter-spacing: -0.045em;
	}
	button {
		background: var(--foreground);
		color: var(--background);
		border-radius: 4rem;
		padding: 0.5rem 0.85rem;
	}
	button:hover {
		outline: 2px solid var(--foreground);
		outline-offset: 2px;
	}
	.empty {
		color: var(--muted-foreground);
		text-align: center;
		display: grid;
		place-items: center;
		flex: 1;
		border: 1px dashed var(--border);
		border-radius: 1rem;
		padding: 0.5rem;
	}
	.compact {
		min-height: 4rem;
		padding-block: 0.5rem;
	}
	.compact .label {
		flex-direction: row;
		align-items: center;
	}
	@media (max-width: 40rem) {
		.pool {
			padding: 0.75rem;
			gap: 0.35rem;
		}
		.label {
			padding-inline: 0 0.25rem;
		}
		strong {
			font-size: 0.9rem;
		}
		.empty {
			font-size: 0.8rem;
		}
	}
</style>
