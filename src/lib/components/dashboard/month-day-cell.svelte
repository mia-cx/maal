<script lang="ts">
	import * as m from '$lib/paraglide/messages';
	import { cn } from '$lib/utils.js';
	import { onMount, tick } from 'svelte';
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
		index,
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
		index: number;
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
	let visibleMealCount = $state(0);
	let measureVersion = 0;
	let lastMeasurementKey = '';

	const dayKey = $derived(dateKey(day));
	const today = $derived(isToday(day));
	const isInMonth = $derived(isSameMonth(day, anchorDate));
	const isWeekend = $derived(day.getDay() === 0 || day.getDay() === 6);
	const previewIndex = $derived(
		dropTarget?.kind === 'date' && dropTarget.date === dayKey ? dropTarget.index : -1
	);
	const previewSourceMeals = $derived(
		previewIndex >= 0 ? meals.filter((meal) => meal.id !== draggingMealId) : meals
	);
	const monthVisibleMeals = $derived(previewSourceMeals.slice(0, visibleMealCount));
	const overflowCount = $derived(Math.max(0, previewSourceMeals.length - visibleMealCount));
	const overflowLabel = $derived(
		visibleMealCount === 0 ? `${overflowCount} meals` : `+${overflowCount} more`
	);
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

	const fitVisibleMeals = async () => {
		const version = ++measureVersion;
		visibleMealCount = previewSourceMeals.length;
		await tick();

		while (
			version === measureVersion &&
			contentElement &&
			contentElement.scrollHeight > contentElement.clientHeight + 1 &&
			visibleMealCount > 0
		) {
			visibleMealCount -= 1;
			await tick();
		}
	};

	onMount(() => {
		const resizeObserver = new ResizeObserver(() => void fitVisibleMeals());
		if (sectionElement) resizeObserver.observe(sectionElement);
		return () => resizeObserver.disconnect();
	});

	$effect(() => {
		if (measurementKey === lastMeasurementKey) return;
		lastMeasurementKey = measurementKey;
		void fitVisibleMeals();
	});
</script>

<!-- svelte-ignore a11y_no_static_element_interactions -->
<section
	bind:this={sectionElement}
	data-meal-drop-kind="date"
	data-meal-drop-date={dayKey}
	class={cn(
		'flex min-h-0 min-w-0 flex-col overflow-hidden border-b border-border/70 p-1 transition-colors duration-[var(--duration-quick)] sm:p-2',
		index % 7 !== 0 && 'border-l',
		isWeekend && !today && 'bg-surface-weekend/60',
		!isInMonth && 'bg-surface-subtle/30',
		outlineDropCell &&
			'bg-[var(--brand-salmon)]/[0.05] ring-2 ring-[var(--brand-salmon)] ring-inset'
	)}
	ondblclick={addMealOnBlankTarget}
>
	<div class="mb-1 flex items-center justify-between gap-0.5 sm:mb-1.5 sm:gap-1">
		{#if day.getDate() === 1}
			<span
				class="hidden text-[0.65rem] font-semibold tracking-[0.04em] text-muted-foreground uppercase sm:inline"
			>
				{new Intl.DateTimeFormat('en', { month: 'short' }).format(day)}
			</span>
		{:else}
			<span></span>
		{/if}
		<button
			type="button"
			class={cn(
				'font-display ml-auto flex size-6 shrink-0 items-center justify-center rounded-full text-[0.7rem] font-semibold tabular-nums transition-[background-color,color] duration-[var(--duration-quick)] sm:size-7 sm:text-xs',
				today
					? 'bg-[var(--brand-salmon)] font-bold text-white'
					: isInMonth
						? 'text-foreground hover:bg-surface-subtle'
						: 'text-muted-foreground/65 hover:bg-surface-subtle hover:text-foreground'
			)}
			onclick={() => onselectdate?.(day)}
			aria-label={m.app_open_date_day_view({ date: dayKey })}
		>
			{day.getDate()}
		</button>
	</div>

	<div
		bind:this={contentElement}
		role="group"
		tabindex="-1"
		aria-label={m.app_add_meal_on_date({ date: dayKey })}
		class="min-h-0 flex-1 space-y-1.5 overflow-hidden"
	>
		<ScheduledMealList
			meals={monthVisibleMeals}
			previewIndex={visiblePreviewIndex}
			{draggingMealId}
			{draggedMeal}
			date={dayKey}
			{onaddmeal}
			compact
			density="title"
			showEmpty={false}
			{onpick}
			{onselect}
			{oncheckin}
		/>
		{#if overflowCount > 0}
			<button
				type="button"
				class="h-5 w-full truncate rounded-md px-1 text-left text-[0.65rem] leading-none font-semibold text-muted-foreground hover:bg-surface-subtle hover:text-foreground sm:px-2 sm:text-[0.7rem]"
				onclick={() => onselectdate?.(day)}
			>
				{overflowLabel}
			</button>
		{/if}
	</div>
</section>
