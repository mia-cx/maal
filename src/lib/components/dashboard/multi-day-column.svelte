<script lang="ts">
	import * as m from '$lib/paraglide/messages';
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
	const shortDayName = (date: Date): string =>
		new Intl.DateTimeFormat('en', { weekday: 'short' }).format(date);
	const previewIndex = $derived(
		dropTarget?.kind === 'date' && dropTarget.date === dayKey ? dropTarget.index : -1
	);
	const previewMeals = $derived(
		previewIndex >= 0 ? meals.filter((meal) => meal.id !== draggingMealId) : meals
	);
	const imageLayout = $derived(
		!onaddmeal || columnHeight >= multiDayTopImageMinHeight ? 'top' : 'side-compact'
	);

	const addMealOnBlankTarget = (event: MouseEvent) =>
		handleBlankScheduleTarget(event, dayKey, onaddmeal);
</script>

<!-- svelte-ignore a11y_no_static_element_interactions -->
<section
	bind:clientHeight={columnHeight}
	data-day-key={dayKey}
	data-meal-drop-kind="date"
	data-meal-drop-date={dayKey}
	class="day flex min-h-full min-w-0 flex-col border-border"
	class:over={previewIndex >= 0}
	class:border-l={index > 0}
	ondblclick={addMealOnBlankTarget}
>
	<div
		class="weekday sticky top-0 z-20 bg-background"
		class:cursor-grab={!!onaddmeal && !draggingScroller}
		class:cursor-grabbing={draggingScroller}
	>
		<span>{shortDayName(day)}</span>
		<time datetime={dayKey} aria-current={isToday(day) ? 'date' : undefined}
			>{day.getDate()}
			{#if isToday(day)}<svg aria-hidden="true" viewBox="0 0 56 48"
					><path d="M43 7C15-6-10 27 14 41S64 19 43 9Q32 2 17 10" /></svg
				>{/if}
		</time>
	</div>
	<div
		role="group"
		tabindex="-1"
		aria-label={m.app_add_meal_on_date({ date: dayKey })}
		class="min-h-0 flex-1 space-y-3 px-2 pb-5"
		class:vacant={!onaddmeal && !meals.length && previewIndex < 0}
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

<style>
	.vacant::after {
		content: '';
		display: block;
		min-height: 9rem;
		border: 2px dashed var(--border);
		border-radius: 1rem;
	}
	.day.over {
		background: var(--muted);
	}
	.weekday {
		display: flex;
		align-items: center;
		justify-content: center;
		gap: 6px;
		padding: 1.25rem 0;
		font: 800 1rem var(--planner-font);
	}
	.weekday span {
		color: var(--muted-foreground);
	}
	time {
		position: relative;
		text-align: center;
		min-width: 2.5rem;
		font: 700 1.625rem var(--planner-heading);
		letter-spacing: -0.06em;
	}
	svg {
		position: absolute;
		width: 3.4rem;
		inset: 50% auto auto 50%;
		transform: translate(-50%, -50%);
		fill: none;
		stroke: var(--brand-salmon);
		stroke-linecap: round;
		stroke-width: 3;
	}
</style>
