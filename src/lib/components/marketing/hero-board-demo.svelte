<script lang="ts">
	import RotateCcwIcon from '@lucide/svelte/icons/rotate-ccw';
	import MealCheckInDialog, {
		type MealCheckInPayload
	} from '$lib/components/dashboard/meal-check-in-dialog.svelte';
	import MealDragOverlay from '$lib/components/dashboard/meal-drag-overlay.svelte';
	import MealPool from '$lib/components/dashboard/meal-pool.svelte';
	import MealPreviewDialog from '$lib/components/dashboard/meal-preview-dialog.svelte';
	import MultiDayColumn from '$lib/components/dashboard/multi-day-column.svelte';
	import { dateKey, formatWeekHeading } from '$lib/components/dashboard/schedule-date';
	import {
		dropTargetFromPointer,
		moveMealToDropTarget
	} from '$lib/components/dashboard/schedule-dnd';
	import {
		isMealInPool,
		sortMealPool,
		sortScheduledMeals
	} from '$lib/components/dashboard/schedule-ordering';
	import type { Meal, MealDropTarget } from '$lib/components/dashboard/schedule-types';
	import { createHeroDemoWeek, demoCurrentUserId, demoMembers } from './demo-meals';

	const initial = createHeroDemoWeek();
	const days = initial.days;
	const quickAddPool: Omit<Meal, 'id'>[] = [
		{
			title: 'Peanut soba noodles',
			prepTimeMinutes: 10,
			cookTimeMinutes: 15,
			baseServings: 2,
			servingsPlanned: 2,
			familiarity: 'safe',
			description: 'Chilled soba tossed with peanut butter, lime, cucumber, and chili oil.',
			ingredients: ['200 g soba noodles', '3 tbsp peanut butter', '1 lime', '1 cucumber'],
			instructions: ['Boil soba 4 minutes and rinse cold.', 'Whisk peanut sauce and toss.']
		},
		{
			title: 'Spiced shakshuka',
			prepTimeMinutes: 10,
			cookTimeMinutes: 25,
			baseServings: 4,
			servingsPlanned: 4,
			familiarity: 'exploration',
			description: 'Eggs poached in cumin-spiced tomatoes with crusty bread.',
			ingredients: ['800 g crushed tomatoes', '4 eggs', '1 red pepper', '1 tsp cumin'],
			instructions: ['Simmer tomatoes and pepper 15 minutes.', 'Crack in eggs and cover 6 minutes.']
		},
		{
			title: 'Warm halloumi wraps',
			prepTimeMinutes: 10,
			cookTimeMinutes: 12,
			baseServings: 2,
			servingsPlanned: 2,
			familiarity: 'safe',
			description: 'Seared halloumi, crisp lettuce, tomatoes, and lemon yogurt in flatbread.',
			ingredients: ['225 g halloumi', '2 flatbreads', '100 g yogurt', '1 lemon'],
			instructions: ['Sear halloumi slices until golden.', 'Wrap with greens and lemon yogurt.']
		}
	];

	let meals = $state<Meal[]>(structuredClone(initial.meals));
	let quickAddCount = $state(0);
	let draggedMeal = $state<Meal | null>(null);
	let draggedPointerId = $state<number | null>(null);
	let dragX = $state(0);
	let dragY = $state(0);
	let dropTarget = $state<MealDropTarget | null>(null);
	let selectedMealId = $state<string | null>(null);
	let previewOpen = $state(false);
	let checkInMealId = $state<string | null>(null);
	let checkInOpen = $state(false);
	let hasInteracted = $state(false);

	const mealPool = $derived(sortMealPool(meals.filter(isMealInPool)));
	const plannedMeals = $derived(meals.filter((meal) => !isMealInPool(meal)));
	const selectedMeal = $derived(meals.find((meal) => meal.id === selectedMealId) ?? null);
	const checkInMeal = $derived(meals.find((meal) => meal.id === checkInMealId) ?? null);
	const weekLabel = $derived(formatWeekHeading(days[1], days[1], 'monday'));

	const mealsForDate = (day: Date): Meal[] => {
		const key = dateKey(day);
		return sortScheduledMeals(plannedMeals.filter((meal) => meal.date === key));
	};

	const resetDemo = () => {
		const fresh = createHeroDemoWeek();
		meals = structuredClone(fresh.meals);
		quickAddCount = 0;
		hasInteracted = false;
	};

	const addSampleMeal = (date?: string) => {
		const template = quickAddPool[quickAddCount % quickAddPool.length];
		quickAddCount += 1;
		const nextMeal: Meal = {
			...template,
			id: `demo-added-${quickAddCount}`,
			date,
			sortOrder: (mealPool.length + 1) * 1000
		};
		meals = [...meals, nextMeal];
		hasInteracted = true;
	};

	const startDrag = (meal: Meal, event: PointerEvent) => {
		if (draggedMeal) return;
		draggedMeal = meal;
		draggedPointerId = event.pointerId;
		dragX = event.clientX;
		dragY = event.clientY;
		dropTarget = dropTargetFromPointer(event, meal, meals);
	};

	const moveDrag = (event: PointerEvent) => {
		if (!draggedMeal || draggedPointerId !== event.pointerId) return;
		dragX = event.clientX;
		dragY = event.clientY;
		dropTarget = dropTargetFromPointer(event, draggedMeal, meals);
	};

	const stopDrag = (event: PointerEvent) => {
		if (!draggedMeal || draggedPointerId !== event.pointerId) return;
		if (dropTarget) {
			meals = moveMealToDropTarget(meals, draggedMeal, dropTarget);
			hasInteracted = true;
		}
		draggedMeal = null;
		draggedPointerId = null;
		dropTarget = null;
	};

	const openMeal = (meal: Meal) => {
		selectedMealId = meal.id;
		previewOpen = true;
	};

	const openCheckIn = (meal: Meal) => {
		checkInMealId = meal.id;
		checkInOpen = true;
	};

	const saveMealChange = (updated: Meal) => {
		meals = meals.map((meal) => (meal.id === updated.id ? updated : meal));
		hasInteracted = true;
	};

	const deleteMeal = (target: Meal) => {
		meals = meals.filter((meal) => meal.id !== target.id);
		selectedMealId = null;
		hasInteracted = true;
	};

	const saveCheckIn = (payload: MealCheckInPayload) => {
		meals = meals.map((meal) => {
			if (meal.id !== payload.meal.id) return meal;
			const nextCook =
				payload.cooked && payload.cookTime ? payload.cookTime : meal.adjustedCookTimeMinutes;
			return {
				...meal,
				status: payload.cooked ? 'cooked' : 'skipped',
				adjustedCookTimeMinutes: nextCook,
				latestCheckIn: {
					verdict: payload.verdict,
					cookTime: payload.cookTime,
					reason: payload.reason
				}
			};
		});
		hasInteracted = true;
	};
</script>

<svelte:window onpointermove={moveDrag} onpointerup={stopDrag} onpointercancel={stopDrag} />

<div
	class="overflow-hidden rounded-2xl border border-border bg-background shadow-[0_24px_60px_-28px_rgb(23_20_18_/_0.18)] dark:shadow-[0_24px_70px_-24px_rgb(0_0_0_/_0.75)]"
	class:select-none={draggedMeal}
>
	<div
		class="flex flex-wrap items-center justify-between gap-3 border-b border-border/80 bg-background px-4 py-3"
	>
		<div class="flex items-center gap-2.5">
			<span aria-hidden="true" class="size-2 rounded-full bg-[var(--brand-salmon)]"></span>
			<span class="font-display text-sm font-semibold tracking-[-0.02em] text-foreground">
				{weekLabel}
			</span>
		</div>

		<div class="flex items-center gap-3 text-xs text-muted-foreground">
			<span class="hidden sm:inline"
				>Drag a meal to another day, click to scale servings, or check in</span
			>
			<button
				type="button"
				onclick={resetDemo}
				disabled={!hasInteracted}
				class="inline-flex h-7 items-center gap-1.5 rounded-full border border-border bg-background px-3 text-xs font-medium text-foreground transition-[opacity,background-color] duration-[var(--duration-quick)] hover:bg-surface-subtle disabled:cursor-default disabled:opacity-40"
			>
				<RotateCcwIcon class="size-3" />
				Reset demo
			</button>
		</div>
	</div>

	<div class="border-b border-border/80">
		<MealPool
			meals={mealPool}
			draggingMealId={draggedMeal?.id}
			{draggedMeal}
			{dropTarget}
			onaddmeal={() => addSampleMeal()}
			onpick={startDrag}
			onselect={openMeal}
		/>
	</div>

	<div
		data-drag-secondary-scroll
		class="grid [scrollbar-width:none] grid-flow-col overflow-x-auto [grid-auto-columns:minmax(196px,1fr)] md:grid-flow-row md:grid-cols-5 [&::-webkit-scrollbar]:hidden"
	>
		{#each days as day, index (dateKey(day))}
			<div class="min-h-[18.5rem]">
				<MultiDayColumn
					{day}
					{index}
					meals={mealsForDate(day)}
					draggingMealId={draggedMeal?.id}
					{draggedMeal}
					{dropTarget}
					onaddmeal={(date) => addSampleMeal(date)}
					onpick={startDrag}
					onselect={openMeal}
					oncheckin={openCheckIn}
				/>
			</div>
		{/each}
	</div>
</div>

<MealDragOverlay meal={draggedMeal} x={dragX} y={dragY} />

<MealPreviewDialog
	bind:open={previewOpen}
	meal={selectedMeal}
	householdMembers={demoMembers}
	onmealchange={saveMealChange}
	onmealdelete={deleteMeal}
/>

<MealCheckInDialog
	bind:open={checkInOpen}
	meal={checkInMeal}
	currentUserId={demoCurrentUserId}
	onsubmit={saveCheckIn}
/>
