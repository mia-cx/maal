<script lang="ts">
	import * as m from '$lib/paraglide/messages';
	import { getLocale } from '$lib/paraglide/runtime';
	import { textScale, usualTextSize } from '$lib/components/text-scale.js';
	import { cn } from '$lib/utils.js';
	import { dateFormat } from './date-format';
	import { getScheduleContext } from './schedule-context';
	import { onMount, tick, untrack } from 'svelte';
	import { dateKey, isSameMonth, isToday } from './schedule-date';
	import { handleBlankScheduleTarget } from './schedule-interactions';
	import ScheduledMealList from './scheduled-meal-list.svelte';
	import type {
		Meal,
		MealAddHandler,
		MealCheckInHandler,
		MealDropTarget,
		MealPickHandler,
		MealSelectHandler
	} from './schedule-types';

	let {
		day,
		anchorDate,
		meals,
		draggingMealId,
		draggedMeal,
		dropTarget,
		onaddmeal,
		onpick,
		onselect,
		oncheckin,
		onselectdate
	}: {
		day: Date;
		anchorDate: Date;
		meals: Meal[];
		draggingMealId?: string;
		draggedMeal?: Meal | null;
		dropTarget?: MealDropTarget | null;
		onaddmeal?: MealAddHandler;
		onpick?: MealPickHandler;
		onselect?: MealSelectHandler;
		oncheckin?: MealCheckInHandler;
		onselectdate?: (date: Date) => void;
	} = $props();

	let sectionElement: HTMLElement;
	let contentElement: HTMLDivElement;
	// Every meal shows until the cell is measured, so a page without JavaScript still has them.
	let visibleMealCount = $state(untrack(() => meals.length));
	/** The cell is too low for the bigger plate of a lone meal. */
	let compact = $state(false);
	let measureVersion = 0;
	let lastMeasurementKey = '';

	const schedule = getScheduleContext();
	const monthName = dateFormat(getLocale(), { month: 'short' });
	const dayKey = $derived(dateKey(day));
	const today = $derived(isToday(day, schedule.now()));
	const isInMonth = $derived(isSameMonth(day, anchorDate));
	const previewIndex = $derived(
		dropTarget?.kind === 'date' && dropTarget.date === dayKey ? dropTarget.index : -1
	);
	const previewSourceMeals = $derived(
		previewIndex >= 0 ? meals.filter((meal) => meal.id !== draggingMealId) : meals
	);
	const monthVisibleMeals = $derived(previewSourceMeals.slice(0, visibleMealCount));
	const overflowCount = $derived(Math.max(0, previewSourceMeals.length - visibleMealCount));
	const outlineDropCell = $derived(previewIndex >= 0 && overflowCount > 0);
	const visiblePreviewIndex = $derived(outlineDropCell ? -1 : previewIndex);
	const measurementKey = $derived(
		[
			dayKey,
			previewIndex,
			draggingMealId ?? '',
			previewSourceMeals.map((meal) => meal.id).join(',')
		].join('|')
	);

	const addMealOnBlankTarget = (event: MouseEvent) =>
		handleBlankScheduleTarget(event, dayKey, onaddmeal);

	/** The height of the line that says how many more meals there are (`h-5`). */
	const overflowLineRem = 1.25;

	/** At most how many meals leave room for that line. It may be one too many, never one too few. */
	const mealsAboveOverflowLine = (): number => {
		const { top } = contentElement.getBoundingClientRect();
		const room = contentElement.clientHeight + 1 - overflowLineRem * usualTextSize * textScale();
		const cards = [...contentElement.querySelectorAll('[data-meal-card-id]')];
		return cards.filter((card) => card.getBoundingClientRect().bottom - top <= room).length;
	};

	/**
	 * Every change makes the browser lay out the month again, and every day in it does this. So it
	 * goes to the number that fits in one step, and only then checks.
	 */
	const fitVisibleMeals = async () => {
		const version = ++measureVersion;
		visibleMealCount = previewSourceMeals.length;
		compact = false;
		await tick();

		while (
			version === measureVersion &&
			contentElement &&
			contentElement.scrollHeight > contentElement.clientHeight + 1 &&
			visibleMealCount > 0
		) {
			if (compact) visibleMealCount -= 1;
			else {
				compact = true;
				// The preview of a dragged meal takes room too, and goes away when not everything fits.
				if (visibleMealCount > 1 && previewIndex < 0) visibleMealCount = mealsAboveOverflowLine();
			}
			await tick();
		}
	};

	onMount(() => {
		// Its first call is the first fit. It comes after the browser's own layout and before the day
		// is on screen, so nothing jumps and no extra layout is needed. An empty day has nothing to fit.
		const resizeObserver = new ResizeObserver(() => {
			if (previewSourceMeals.length > 0 || previewIndex >= 0) void fitVisibleMeals();
		});
		if (sectionElement) resizeObserver.observe(sectionElement);
		return () => resizeObserver.disconnect();
	});

	$effect(() => {
		if (measurementKey === lastMeasurementKey) return;
		const isFirst = lastMeasurementKey === '';
		lastMeasurementKey = measurementKey;
		if (!isFirst && (previewSourceMeals.length > 0 || previewIndex >= 0)) void fitVisibleMeals();
	});
</script>

<!-- svelte-ignore a11y_no_static_element_interactions -->
<section
	bind:this={sectionElement}
	data-meal-drop-kind="date"
	data-meal-drop-date={dayKey}
	class={cn(
		'@container/day flex min-h-0 min-w-0 flex-col overflow-hidden rounded-2xl p-0.5 @min-[40rem]/month:p-2',
		today && 'bg-[var(--lane)]',
		outlineDropCell && 'ring-2 ring-[var(--brand-salmon)] ring-inset'
	)}
	ondblclick={addMealOnBlankTarget}
>
	<button
		type="button"
		class={cn(
			'numeral mb-1 inline-flex h-7 w-fit min-w-7 shrink-0 items-center justify-center gap-1 self-center rounded-full text-[0.9375rem] leading-none font-bold tabular-nums @min-[7rem]/day:self-start',
			today
				? 'bg-[var(--brand-salmon)] px-1.5 text-white'
				: isInMonth
					? 'hover:bg-muted @min-[7rem]/day:justify-start @min-[7rem]/day:pl-1'
					: 'text-muted-foreground hover:bg-muted @min-[7rem]/day:justify-start @min-[7rem]/day:pl-1'
		)}
		onclick={() => onselectdate?.(day)}
		aria-label={m.app_open_date_day_view({ date: dayKey })}
	>
		{day.getDate()}
		{#if day.getDate() === 1}
			<span class="hidden @min-[7rem]/day:inline">{monthName.format(day)}</span>
		{/if}
	</button>

	<div
		bind:this={contentElement}
		role="group"
		tabindex="-1"
		aria-label={m.app_add_meal_on_date({ date: dayKey })}
		class="min-h-0 flex-1 space-y-1 overflow-hidden px-0.5 @min-[7rem]/day:space-y-1.5"
	>
		<ScheduledMealList
			meals={monthVisibleMeals}
			previewIndex={visiblePreviewIndex}
			{draggingMealId}
			{draggedMeal}
			date={dayKey}
			{onaddmeal}
			layout="mini"
			showEmpty={false}
			{compact}
			{onpick}
			{onselect}
			{oncheckin}
		/>
		{#if overflowCount > 0}
			<button
				type="button"
				class="h-5 w-full truncate rounded-md text-center text-xs leading-none font-semibold text-muted-foreground hover:text-foreground @min-[7rem]/day:text-left"
				onclick={() => onselectdate?.(day)}
			>
				<span aria-hidden="true">+{overflowCount}</span>
				<span class="sr-only">{m.plan_more_meals({ count: overflowCount })}</span>
			</button>
		{/if}
	</div>
</section>

<style>
	.numeral {
		font-family: var(--font-display);
	}
</style>
