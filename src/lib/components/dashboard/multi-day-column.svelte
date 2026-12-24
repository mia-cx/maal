<script lang="ts">
	import * as m from '$lib/paraglide/messages';
	import PlusIcon from '@lucide/svelte/icons/plus';
	import { cn } from '$lib/utils.js';
	import { dateKey, isToday } from './schedule-date';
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
		index,
		meals,
		draggingScroller = false,
		draggingMealId,
		draggedMeal,
		dropTarget,
		onaddmeal,
		onpick,
		onselect,
		oncheckin
	}: {
		day: Date;
		index: number;
		meals: Meal[];
		draggingScroller?: boolean;
		draggingMealId?: string;
		draggedMeal?: Meal | null;
		dropTarget?: MealDropTarget | null;
		onaddmeal?: MealAddHandler;
		onpick?: MealPickHandler;
		onselect?: MealSelectHandler;
		oncheckin?: MealCheckInHandler;
	} = $props();

	let columnHeight = $state(0);

	const multiDayTopImageMinHeight = 520;
	const dayKey = $derived(dateKey(day));
	const today = $derived(isToday(day));
	const isWeekend = $derived(day.getDay() === 0 || day.getDay() === 6);
	const showMonthTag = $derived(day.getDate() === 1 || index === 0);
	const shortDayName = (date: Date): string =>
		new Intl.DateTimeFormat('en', { weekday: 'short' }).format(date);
	const shortMonthName = (date: Date): string =>
		new Intl.DateTimeFormat('en', { month: 'short' }).format(date);
	const previewIndex = $derived(
		dropTarget?.kind === 'date' && dropTarget.date === dayKey ? dropTarget.index : -1
	);
	const previewMeals = $derived(
		previewIndex >= 0 ? meals.filter((meal) => meal.id !== draggingMealId) : meals
	);
	const imageLayout = $derived(columnHeight >= multiDayTopImageMinHeight ? 'top' : 'side-compact');

	const addMealOnBlankTarget = (event: MouseEvent) =>
		handleBlankScheduleTarget(event, dayKey, onaddmeal);
</script>

<!-- svelte-ignore a11y_no_static_element_interactions -->
<section
	bind:clientHeight={columnHeight}
	data-day-key={dayKey}
	data-meal-drop-kind="date"
	data-meal-drop-date={dayKey}
	class={cn(
		'group/day flex min-h-full min-w-0 flex-col border-border/70 transition-colors duration-[var(--duration-quick)]',
		index > 0 && 'border-l',
		isWeekend && !today && 'bg-surface-weekend/70',
		previewIndex >= 0 && 'bg-surface-subtle/50'
	)}
	ondblclick={addMealOnBlankTarget}
>
	<div
		class={cn(
			'sticky top-0 z-20 flex items-center justify-between gap-2 border-b border-border/70 bg-background/92 px-3.5 pt-3 pb-2.5 backdrop-blur-md',
			isWeekend && !today && 'bg-surface-weekend/92',
			today && 'border-t-2 border-t-[var(--brand-salmon)] pt-[10px]'
		)}
		class:cursor-grab={!draggingScroller}
		class:cursor-grabbing={draggingScroller}
	>
		<div class="flex min-w-0 items-baseline gap-2">
			<span
				class={cn(
					'text-[0.6875rem] font-semibold tracking-[0.06em] uppercase',
					today ? 'text-[var(--brand-salmon)]' : 'text-muted-foreground'
				)}
			>
				{shortDayName(day)}
			</span>
			<span
				class={cn(
					'font-display inline-flex items-center justify-center tabular-nums leading-none',
					today
						? 'h-7 min-w-7 rounded-full bg-[var(--brand-salmon)] px-2 text-sm font-bold text-white'
						: 'text-lg font-semibold text-foreground'
				)}
			>
				{day.getDate()}
			</span>
			{#if showMonthTag}
				<span class="text-[0.6875rem] font-medium text-muted-foreground">
					{shortMonthName(day)}
				</span>
			{/if}
		</div>

		{#if onaddmeal}
			<button
				type="button"
				aria-label={m.app_add_meal_on_date({ date: dayKey })}
				class="inline-flex size-6 shrink-0 items-center justify-center rounded-full text-muted-foreground opacity-0 transition-[opacity,background-color,color] duration-[var(--duration-quick)] group-hover/day:opacity-100 hover:bg-surface-subtle hover:text-foreground focus-visible:opacity-100"
				onclick={() => onaddmeal?.(dayKey)}
			>
				<PlusIcon class="size-3.5" />
			</button>
		{/if}
	</div>

	<div
		role="group"
		tabindex="-1"
		aria-label={m.app_add_meal_on_date({ date: dayKey })}
		class="min-h-0 flex-1 space-y-2.5 p-2.5"
	>
		<ScheduledMealList
			meals={previewMeals}
			{previewIndex}
			{draggingMealId}
			{draggedMeal}
			date={dayKey}
			{onaddmeal}
			showImages
			{imageLayout}
			{onpick}
			{onselect}
			{oncheckin}
		/>
	</div>
</section>
