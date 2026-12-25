<script lang="ts">
	import EmptyScheduleSlot from './empty-schedule-slot.svelte';
	import MealDropSkeleton from './meal-drop-skeleton.svelte';
	import MealPlanCard from './meal-plan-card.svelte';
	import type {
		Meal,
		MealAddHandler,
		MealCardLayout,
		MealCheckInHandler,
		MealPickHandler,
		MealSelectHandler
	} from './schedule-types';

	let {
		meals,
		previewIndex = -1,
		draggingMealId,
		draggedMeal,
		layout = 'column',
		showEmpty = true,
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
		layout?: MealCardLayout;
		showEmpty?: boolean;
		date?: string;
		onaddmeal?: MealAddHandler;
		onpick?: MealPickHandler;
		onselect?: MealSelectHandler;
		oncheckin?: MealCheckInHandler;
	} = $props();

	/** PROTOTYPE: a day with only cooking on it still has room for a dinner. */
	const nothingToEat = $derived(
		meals.every((meal) => meal.batch?.role === 'cook' && !meal.servingsPlanned)
	);
	const solo = $derived(meals.length + (previewIndex >= 0 ? 1 : 0) === 1);
</script>

{#each meals as meal, index (meal.id)}
	{#if previewIndex === index}
		<MealDropSkeleton meal={draggedMeal} {layout} {solo} />
	{/if}
	<MealPlanCard
		{meal}
		{layout}
		{solo}
		hidden={previewIndex < 0 && meal.id === draggingMealId}
		{onpick}
		{onselect}
		{oncheckin}
		class="w-full"
	/>
{/each}
{#if previewIndex >= meals.length}
	<MealDropSkeleton meal={draggedMeal} {layout} {solo} />
{:else if showEmpty && nothingToEat}
	<EmptyScheduleSlot {date} {layout} {onaddmeal} />
{/if}
