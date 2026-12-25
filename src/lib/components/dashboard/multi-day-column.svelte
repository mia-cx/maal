<script lang="ts">
	import * as m from '$lib/paraglide/messages';
	import SnowflakeIcon from '@lucide/svelte/icons/snowflake';
	import DayNumeral from './day-numeral.svelte';
	import { dateKey, isToday } from './schedule-date';
	import { getScheduleContext } from './schedule-context';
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
		weekStart = false,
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
		/** Draws the line between two weeks. */
		weekStart?: boolean;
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

	const schedule = getScheduleContext();
	const weekday = new Intl.DateTimeFormat('en', { weekday: 'short' });
	const month = new Intl.DateTimeFormat('en', { month: 'short' });

	const dayKey = $derived(dateKey(day));
	const today = $derived(isToday(day, schedule.now()));
	const previewIndex = $derived(
		dropTarget?.kind === 'date' && dropTarget.date === dayKey ? dropTarget.index : -1
	);
	const previewMeals = $derived(
		previewIndex >= 0 ? meals.filter((meal) => meal.id !== draggingMealId) : meals
	);
</script>

<!-- svelte-ignore a11y_no_static_element_interactions -->
<section
	data-day-key={dayKey}
	data-meal-drop-kind="date"
	data-meal-drop-date={dayKey}
	class={[
		'flex min-h-full min-w-0 flex-col border-border',
		weekStart && 'border-l',
		today && 'bg-[var(--lane)] [--pot-ground:var(--lane)]',
		schedule.isClosed?.(dayKey) && 'opacity-30'
	]}
	ondblclick={(event) => handleBlankScheduleTarget(event, dayKey, onaddmeal)}
>
	<div
		class={[
			'sticky top-0 z-20 flex items-center gap-2 px-3 pt-3 pb-2',
			today ? 'bg-[var(--lane)]' : 'bg-background',
			draggingScroller ? 'cursor-grabbing' : 'cursor-grab'
		]}
	>
		<DayNumeral {day} {today} />
		<span class="text-[0.8125rem] leading-tight font-semibold">
			{weekday.format(day)}
			<span class="block font-normal text-muted-foreground">{month.format(day)}</span>
		</span>
	</div>
	<div
		role="group"
		tabindex="-1"
		aria-label={m.app_add_meal_on_date({ date: dayKey })}
		class="min-h-0 flex-1 space-y-6 px-3 pt-2 pb-8"
	>
		<ScheduledMealList
			meals={previewMeals}
			{previewIndex}
			{draggingMealId}
			{draggedMeal}
			date={dayKey}
			{onaddmeal}
			{onpick}
			{onselect}
			{oncheckin}
		/>
		{#each schedule.takeOut?.(dayKey) ?? [] as title (title)}
			<p class="flex gap-1.5 text-[0.8125rem] leading-snug font-medium">
				<SnowflakeIcon class="mt-0.5 size-3.5 shrink-0" />
				Take {title} out of the freezer
			</p>
		{/each}
	</div>
</section>
