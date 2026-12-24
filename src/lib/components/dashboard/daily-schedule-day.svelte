<script lang="ts">
	import * as m from '$lib/paraglide/messages';
	import PlusIcon from '@lucide/svelte/icons/plus';
	import { cn } from '$lib/utils.js';
	import { dateKey, formatDayHeading, isToday } from './schedule-date';
	import { handleBlankScheduleTarget } from './schedule-interactions';
	import ScheduledMealList from './scheduled-meal-list.svelte';
	import type {
		Meal,
		MealAddHandler,
		MealDropTarget,
		MealCheckInHandler,
		MealPickHandler,
		MealSelectHandler
	} from './schedule-types';

	let {
		day,
		meals,
		mealPoolOffset,
		draggingMealId,
		draggedMeal,
		dropTarget,
		onaddmeal,
		onpick,
		onselect,
		oncheckin
	}: {
		day: Date;
		meals: Meal[];
		mealPoolOffset: number;
		draggingMealId?: string;
		draggedMeal?: Meal | null;
		dropTarget?: MealDropTarget | null;
		onaddmeal?: MealAddHandler;
		onpick?: MealPickHandler;
		onselect?: MealSelectHandler;
		oncheckin?: MealCheckInHandler;
	} = $props();

	const dayKey = $derived(dateKey(day));
	const today = $derived(isToday(day));
	const previewIndex = $derived(
		dropTarget?.kind === 'date' && dropTarget.date === dayKey ? dropTarget.index : -1
	);
	const previewMeals = $derived(
		previewIndex >= 0 ? meals.filter((meal) => meal.id !== draggingMealId) : meals
	);

	const addMealOnBlankTarget = (event: MouseEvent) =>
		handleBlankScheduleTarget(event, dayKey, onaddmeal);
</script>

<!-- svelte-ignore a11y_no_static_element_interactions -->
<section
	class="border-b border-border/70"
	data-day-key={dayKey}
	data-meal-drop-kind="date"
	data-meal-drop-date={dayKey}
	data-today={today ? 'daily' : undefined}
	ondblclick={addMealOnBlankTarget}
>
	<div
		data-daily-date
		class="sticky z-20 border-b border-border/70 bg-background/92 backdrop-blur-md"
		style:top="{mealPoolOffset}px"
	>
		<div class="mx-auto flex max-w-3xl items-center justify-between gap-3 px-4 py-2.5">
			<span
				class={cn(
					'font-display inline-flex items-center text-sm font-semibold tracking-[-0.015em]',
					today
						? 'rounded-full bg-[var(--brand-salmon)] px-3 py-1 text-xs font-bold text-white'
						: 'text-foreground'
				)}
			>
				{formatDayHeading(day)}
			</span>
			{#if onaddmeal}
				<button
					type="button"
					aria-label={m.app_add_meal_on_date({ date: dayKey })}
					class="inline-flex size-7 items-center justify-center rounded-full text-muted-foreground transition-colors duration-[var(--duration-quick)] hover:bg-surface-subtle hover:text-foreground"
					onclick={() => onaddmeal?.(dayKey)}
				>
					<PlusIcon class="size-4" />
				</button>
			{/if}
		</div>
	</div>
	<div
		role="group"
		tabindex="-1"
		aria-label={m.app_add_meal_on_date({ date: dayKey })}
		class="mx-auto max-w-3xl space-y-2.5 px-4 py-3"
	>
		<ScheduledMealList
			meals={previewMeals}
			{previewIndex}
			{draggingMealId}
			{draggedMeal}
			date={dayKey}
			{onaddmeal}
			density="detail"
			showImages
			{onpick}
			{onselect}
			{oncheckin}
		/>
	</div>
</section>
