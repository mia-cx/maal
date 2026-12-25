<script lang="ts">
	import { onMount } from 'svelte';
	import { MealDrag } from '$lib/components/dashboard/meal-drag.svelte.js';
	import MealDragOverlay from '$lib/components/dashboard/meal-drag-overlay.svelte';
	import MealPool from '$lib/components/dashboard/meal-pool.svelte';
	import MultiDayColumn from '$lib/components/dashboard/multi-day-column.svelte';
	import { setScheduleContext } from '$lib/components/dashboard/schedule-context.js';
	import { dateKey } from '$lib/components/dashboard/schedule-date.js';
	import { moveMealToDropTarget } from '$lib/components/dashboard/schedule-dnd.js';
	import {
		isMealInPool,
		sortMealPool,
		sortScheduledMeals
	} from '$lib/components/dashboard/schedule-ordering.js';
	import type { Meal, MealCheckInPayload } from '$lib/components/dashboard/schedule-types.js';
	import type { RecipeMenuItem } from '$lib/components/menu/index.js';
	import * as m from '$lib/paraglide/messages';
	import {
		boardMeals,
		demoNow,
		demoRecipes,
		demoUserId,
		demoWeek,
		mealFromRecipe
	} from './sample-week';

	/** `oncarry` hears when a plate is picked up and put down, so the whole page can show that pointer. */
	let { oncarry }: { oncarry?: (carrying: boolean) => void } = $props();

	/** One week of the real calendar. It lives in memory and never opens the visitor's Maal data. */
	let meals = $state(boardMeals());
	const recipes = demoRecipes();
	let selectedId = $state<string | null>(null);
	let addDate = $state<string | undefined>();
	let open = $state<'preview' | 'check-in' | 'add' | null>(null);
	let addError = $state<string | null>(null);
	let board: HTMLElement;
	let days: HTMLElement;

	const selected = $derived(meals.find(({ id }) => id === selectedId) ?? null);
	const pool = $derived(sortMealPool(meals.filter(isMealInPool)));
	const mealsOn = (key: string) => sortScheduledMeals(meals.filter(({ date }) => date === key));

	const drag = new MealDrag(
		() => meals,
		(meal, target) => (meals = moveMealToDropTarget(meals, meal, target))
	);
	$effect(() => oncarry?.(drag.meal !== null));
	setScheduleContext({
		now: demoNow,
		inPage: true,
		get landedMealId() {
			return drag.landedMealId;
		}
	});

	// The dialogs carry a date picker and forms, so they load when someone first opens one.
	type Dialogs = {
		Preview: typeof import('$lib/components/dashboard/meal-preview-dialog.svelte').default;
		CheckIn: typeof import('$lib/components/dashboard/meal-check-in-dialog.svelte').default;
		Add: typeof import('$lib/components/dashboard/add-meal-dialog.svelte').default;
	};
	let dialogs = $state.raw<Dialogs | null>(null);
	const show = async (dialog: NonNullable<typeof open>) => {
		if (!dialogs) {
			const [preview, checkIn, add] = await Promise.all([
				import('$lib/components/dashboard/meal-preview-dialog.svelte'),
				import('$lib/components/dashboard/meal-check-in-dialog.svelte'),
				import('$lib/components/dashboard/add-meal-dialog.svelte')
			]);
			dialogs = { Preview: preview.default, CheckIn: checkIn.default, Add: add.default };
		}
		open = dialog;
	};
	const select = (meal: Meal) => {
		selectedId = meal.id;
		void show('preview');
	};
	const checkIn = (meal: Meal) => {
		selectedId = meal.id;
		void show('check-in');
	};
	const add = (date?: string) => {
		addDate = date;
		addError = null;
		void show('add');
	};

	const replace = (next: Meal) => {
		meals = meals.map((meal) => (meal.id === next.id ? next : meal));
	};
	const addMeal = (recipe: RecipeMenuItem) => {
		const meal = mealFromRecipe(recipe, crypto.randomUUID(), addDate);
		meals = [...meals, meal];
		drag.landedMealId = meal.id;
		open = null;
	};
	const saveCheckIn = ({ meal, cooked, verdict, cookTime, reason }: MealCheckInPayload) =>
		replace({
			...meal,
			status: cooked ? 'cooked' : 'skipped',
			latestVerdict: verdict,
			latestCheckIn: { verdict, cookTime, reason }
		});

	onMount(() => {
		// The browser only asks before scrolling where a listener like this was there first.
		const holdPage = (event: TouchEvent) => {
			if (drag.meal) event.preventDefault();
		};
		board.addEventListener('touchmove', holdPage, { passive: false });
		// Where the week doesn't fit, start at today. An observer calls after the browser's own layout,
		// so this doesn't force another one while the page loads.
		const observer = new ResizeObserver(() => {
			observer.disconnect();
			const today = days.querySelector<HTMLElement>(`[data-day-key="${dateKey(demoNow())}"]`);
			if (today && days.scrollWidth > days.clientWidth) days.scrollLeft = today.offsetLeft;
		});
		observer.observe(days);
		return () => {
			observer.disconnect();
			board.removeEventListener('touchmove', holdPage);
		};
	});
</script>

<svelte:window
	onpointerdown={drag.startSecondaryScroll}
	onpointermove={drag.move}
	onpointerup={drag.stop}
	onpointercancel={drag.stop}
/>

<div
	bind:this={board}
	class="overflow-hidden rounded-[2rem] bg-background text-foreground ring-1 ring-border"
	class:select-none={drag.meal}
>
	<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
	<div
		bind:this={days}
		role="region"
		aria-label={m.landing_board_label()}
		tabindex="0"
		class="relative grid min-h-[34rem] auto-cols-[minmax(10.5rem,1fr)] [scrollbar-width:none] grid-flow-col overflow-x-auto -outline-offset-4! [&::-webkit-scrollbar]:hidden"
	>
		{#each demoWeek as day (dateKey(day))}
			<MultiDayColumn
				{day}
				meals={mealsOn(dateKey(day))}
				draggingMealId={drag.meal?.id}
				draggedMeal={drag.meal}
				dropTarget={drag.target}
				onaddmeal={add}
				onpick={drag.start}
				onselect={select}
				oncheckin={checkIn}
			/>
		{/each}
	</div>
	<MealPool
		meals={pool}
		draggingMealId={drag.meal?.id}
		draggedMeal={drag.meal}
		dropTarget={drag.target}
		onaddmeal={() => add()}
		onpick={drag.start}
		onselect={select}
	/>
</div>
<MealDragOverlay {drag} />

{#if dialogs}
	<dialogs.Preview
		bind:open={() => open === 'preview', (value) => (open = value ? 'preview' : null)}
		meal={selected}
		householdMembers={[
			{
				id: demoUserId,
				userId: demoUserId,
				name: m.landing_board_you(),
				email: '',
				role: 'admin'
			}
		]}
		onmealchange={replace}
		onmealdelete={(meal) => (meals = meals.filter(({ id }) => id !== meal.id))}
	/>
	<dialogs.CheckIn
		bind:open={() => open === 'check-in', (value) => (open = value ? 'check-in' : null)}
		meal={selected}
		currentUserId={demoUserId}
		onsubmit={saveCheckIn}
	/>
	<dialogs.Add
		bind:open={() => open === 'add', (value) => (open = value ? 'add' : null)}
		{recipes}
		error={addError}
		onexisting={addMeal}
		onnewrecipe={(title) => addMeal({ ...recipes[0]!, id: 'custom', title })}
		onurl={() => (addError = m.landing_board_no_links())}
	/>
{/if}
