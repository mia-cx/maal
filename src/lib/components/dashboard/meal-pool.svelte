<script lang="ts">
	import * as m from '$lib/paraglide/messages';
	import type { Snippet } from 'svelte';
	import PlusIcon from '@lucide/svelte/icons/plus';
	import MealDropSkeleton from './meal-drop-skeleton.svelte';
	import MealPlanCard from './meal-plan-card.svelte';
	import type {
		Meal,
		MealAddHandler,
		MealDropTarget,
		MealPickHandler,
		MealSelectHandler
	} from './schedule-types';

	/** The salmon tray at the table's edge. Meals wait here until they get a day. */
	let {
		meals,
		draggingMealId,
		draggedMeal,
		dropTarget,
		onaddmeal,
		onpick,
		onselect,
		action
	}: {
		meals: Meal[];
		draggingMealId?: string;
		draggedMeal?: Meal | null;
		dropTarget?: MealDropTarget | null;
		onaddmeal?: MealAddHandler;
		onpick?: MealPickHandler;
		onselect?: MealSelectHandler;
		/** PROTOTYPE: one more button beside Add meal. */
		action?: Snippet;
	} = $props();

	const headingId = $props.id();
	const ticketClass =
		'h-[4.5rem] max-w-[15rem] shrink-0 rounded-full bg-[var(--ticket)] text-foreground [--pot-ground:var(--ticket)]';
	const previewIndex = $derived(dropTarget?.kind === 'pool' ? dropTarget.index : -1);
	const previewMeals = $derived(
		previewIndex >= 0 ? meals.filter((meal) => meal.id !== draggingMealId) : meals
	);
</script>

<section
	aria-labelledby={headingId}
	data-meal-drop-kind="pool"
	class="@container/tray shrink-0 bg-[var(--brand-salmon)] text-white"
>
	<div
		class="flex flex-col gap-x-6 pt-2.5 pb-[calc(env(safe-area-inset-bottom)+0.75rem)] @min-[40rem]/tray:flex-row @min-[40rem]/tray:items-center @min-[40rem]/tray:pt-3 @min-[40rem]/tray:pl-6"
	>
		<div
			class="flex shrink-0 items-center justify-between gap-x-4 px-4 pb-1.5 @min-[40rem]/tray:p-0"
		>
			<h2 id={headingId} class="text-lg leading-none whitespace-nowrap">{m.plan_no_day_yet()}</h2>
			{#if action}<div class="ml-auto">{@render action()}</div>{/if}
			<button
				type="button"
				aria-label={m.plan_add_meal()}
				title={m.plan_add_meal()}
				class="on-salmon grid size-10 shrink-0 place-items-center rounded-full bg-white text-[var(--brand-salmon)] transition-transform hover:scale-105 active:scale-95 @min-[40rem]/tray:size-12"
				onclick={() => onaddmeal?.()}
			>
				<PlusIcon class="size-5" strokeWidth={3} />
			</button>
		</div>
		<div
			data-drag-secondary-scroll
			class="flex h-[4.5rem] min-w-0 flex-1 [scrollbar-width:none] items-stretch gap-2 overflow-x-auto px-4 @min-[40rem]/tray:pl-0 [&::-webkit-scrollbar]:hidden"
		>
			{#each previewMeals as meal, index (meal.id)}
				{#if previewIndex === index}
					<MealDropSkeleton meal={draggedMeal} layout="ticket" class={ticketClass} />
				{/if}
				<MealPlanCard
					{meal}
					layout="ticket"
					hidden={previewIndex < 0 && meal.id === draggingMealId}
					{onpick}
					{onselect}
					class={['on-salmon', ticketClass].join(' ')}
				/>
			{/each}
			{#if previewIndex >= previewMeals.length}
				<MealDropSkeleton meal={draggedMeal} layout="ticket" class={ticketClass} />
			{:else if meals.length === 0}
				<p class="max-w-[24rem] self-center text-sm leading-snug font-semibold text-pretty">
					{m.plan_no_day_yet_empty()}
				</p>
			{/if}
		</div>
	</div>
</section>
