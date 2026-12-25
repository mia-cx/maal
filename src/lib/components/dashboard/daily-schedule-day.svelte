<script lang="ts">
	import * as m from '$lib/paraglide/messages';
	import SnowflakeIcon from '@lucide/svelte/icons/snowflake';
	import DayNumeral from './day-numeral.svelte';
	import { dateKey, formatDayHeading, isToday } from './schedule-date';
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
		meals,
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
		draggingMealId?: string;
		draggedMeal?: Meal | null;
		dropTarget?: MealDropTarget | null;
		onaddmeal?: MealAddHandler;
		onpick?: MealPickHandler;
		onselect?: MealSelectHandler;
		oncheckin?: MealCheckInHandler;
	} = $props();

	const schedule = getScheduleContext();
	const dayKey = $derived(dateKey(day));
	const today = $derived(isToday(day, schedule.now()));
	const heading = $derived(formatDayHeading(day, schedule.now()));
	const previewIndex = $derived(
		dropTarget?.kind === 'date' && dropTarget.date === dayKey ? dropTarget.index : -1
	);
	const previewMeals = $derived(
		previewIndex >= 0 ? meals.filter((meal) => meal.id !== draggingMealId) : meals
	);
</script>

<!-- svelte-ignore a11y_no_static_element_interactions -->
<section
	class="border-b border-border"
	data-day-key={dayKey}
	data-meal-drop-kind="date"
	data-meal-drop-date={dayKey}
	data-today={today ? 'daily' : undefined}
	ondblclick={(event) => handleBlankScheduleTarget(event, dayKey, onaddmeal)}
>
	<div class="mx-auto max-w-4xl">
		<h2
			data-daily-date
			class="sticky top-0 z-20 flex items-center gap-3 bg-background px-4 py-3 text-base md:px-6"
		>
			<DayNumeral {day} {today} large />
			{heading}
		</h2>
		<div
			role="group"
			tabindex="-1"
			aria-label={m.app_add_meal_on_date({ date: dayKey })}
			class="space-y-8 px-4 pt-2 pb-10 md:px-6 md:pl-[5.75rem]"
		>
			<ScheduledMealList
				meals={previewMeals}
				{previewIndex}
				{draggingMealId}
				{draggedMeal}
				date={dayKey}
				layout="feature"
				{onaddmeal}
				{onpick}
				{onselect}
				{oncheckin}
			/>
			{#each schedule.takeOut?.(dayKey) ?? [] as title (title)}
				<p class="flex items-center gap-2 text-base font-medium">
					<SnowflakeIcon class="size-4 shrink-0" /> Take {title} out of the freezer
				</p>
			{/each}
		</div>
	</div>
</section>
