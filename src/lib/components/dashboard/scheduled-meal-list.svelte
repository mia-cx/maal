<script lang="ts">
	import EmptyScheduleSlot from './empty-schedule-slot.svelte';
	import MealDropSkeleton from './meal-drop-skeleton.svelte';
	import PlannedMeal from './planned-meal.svelte';
	import type {
		Meal,
		MealAddHandler,
		MealCardDensity,
		MealCheckInHandler,
		MealPickHandler,
		MealSelectHandler
	} from './schedule-types';

	let {
		meals,
		previewIndex = -1,
		draggingMealId,
		draggedMeal,
		density = 'summary',
		compact = false,
		showEmpty = true,
		showImages = false,
		imageLayout = 'side',
		cardClass,
		date,
		onaddmeal,
		onpick,
		onselect,
		oncheckin
	}: {
		meals: Meal[];
		previewIndex?: number;
		draggingMealId?: string;
		draggedMeal?: Meal | null;
		density?: MealCardDensity;
		compact?: boolean;
		showEmpty?: boolean;
		showImages?: boolean;
		imageLayout?: 'side' | 'side-compact' | 'top' | 'adaptive';
		cardClass?: string;
		date?: string;
		onaddmeal?: MealAddHandler;
		onpick?: MealPickHandler;
		onselect?: MealSelectHandler;
		oncheckin?: MealCheckInHandler;
	} = $props();
</script>

{#each meals as meal, index (meal.id)}
	{#if previewIndex === index}
		<MealDropSkeleton meal={draggedMeal} {density} {showImages} {imageLayout} />
	{/if}
	<PlannedMeal
		{meal}
		{density}
		{compact}
		showImage={showImages}
		{imageLayout}
		hidden={previewIndex < 0 && meal.id === draggingMealId}
		{onpick}
		{onselect}
		{oncheckin}
		class={cardClass}
	/>
{/each}
{#if previewIndex >= meals.length}
	<MealDropSkeleton meal={draggedMeal} {density} {showImages} {imageLayout} />
{:else if showEmpty && onaddmeal}
	<div class="min-h-8" class:another={meals.length > 0}>
		<EmptyScheduleSlot {date} {onaddmeal} />
	</div>
{/if}

<style>
	.another :global(button) {
		border-color: transparent;
		min-height: 2.5rem;
	}
	@media (hover: hover) {
		.another:not(:focus-within, :hover) {
			opacity: 0;
		}
	}
</style>
