<script lang="ts">
	// PROTOTYPE, throwaway. Question: how does it look and feel to cook once and eat for days?
	// Open questions and the answers not built are in NOTES.md.
	import { page } from '$app/state';
	import UndoIcon from '@lucide/svelte/icons/undo-2';
	import AddMealDialog from '$lib/components/dashboard/add-meal-dialog.svelte';
	import ContinuousSchedule from '$lib/components/dashboard/continuous-schedule.svelte';
	import MealDragOverlay from '$lib/components/dashboard/meal-drag-overlay.svelte';
	import { MealDrag } from '$lib/components/dashboard/meal-drag.svelte.js';
	import MealPool from '$lib/components/dashboard/meal-pool.svelte';
	import { mealCanCheckIn } from '$lib/components/dashboard/meal-time';
	import MonthSchedule from '$lib/components/dashboard/month-schedule.svelte';
	import MultiDaySchedule from '$lib/components/dashboard/multi-day-schedule.svelte';
	import { setScheduleContext } from '$lib/components/dashboard/schedule-context';
	import {
		addDays,
		addMonths,
		dateFromKey,
		dateKey,
		monthHeading,
		startOfDay,
		weekHeading
	} from '$lib/components/dashboard/schedule-date';
	import ScheduleHeader from '$lib/components/dashboard/schedule-header.svelte';
	import { isMealInPool, sortMealPool } from '$lib/components/dashboard/schedule-ordering';
	import type {
		Meal,
		MealCheckInPayload,
		ScheduleMode
	} from '$lib/components/dashboard/schedule-types';
	import type { RecipeMenuItem } from '$lib/components/menu/index.js';
	import { demoRecipes, mealFromRecipe } from '$lib/components/marketing/home/sample-week';
	import BatchSheet from './batch-sheet.svelte';
	import {
		addOn,
		batchOf,
		canDrop,
		checkInLeftover,
		cookOf,
		count,
		drop,
		fillFreeDays,
		freshId,
		leftoversOf,
		present,
		rules,
		setMade,
		setPortions,
		sideEffects,
		skipCooking,
		storage,
		takeOutOn,
		waiting,
		weekday
	} from './batches';
	import CookCheckIn from './cook-check-in.svelte';
	import LeftoverCheckIn from './leftover-check-in.svelte';
	import { situations, sunday } from './situations';

	const eveningHour = 20;
	const first =
		situations.find(({ id }) => id === page.url.searchParams.get('start')) ?? situations[0]!;
	const modes: Record<string, ScheduleMode> = { week: 'multi-day', month: 'monthly', day: 'daily' };

	let situationId = $state(first.id);
	let now = $state(first.now);
	let meals = $state.raw<Meal[]>(first.meals());
	let history = $state.raw<{ meals: Meal[]; now: Date }[]>([]);
	let notice = $state('');
	let mode = $state<ScheduleMode>(
		modes[page.url.searchParams.get('view') ?? 'week'] ?? 'multi-day'
	);
	let anchorDate = $state(dateFromKey(sunday));
	let step = $state(7);
	let selectedId = $state<string | null>(null);
	let open = $state<'sheet' | 'cook' | 'leftover' | 'add' | null>(null);
	let addDate = $state<string | undefined>();

	const situation = $derived(situations.find(({ id }) => id === situationId)!);
	const today = $derived(dateKey(now));
	const shown = $derived(present(meals));
	const pool = $derived(sortMealPool(shown.filter(isMealInPool)));
	const planned = $derived(shown.filter((meal) => !isMealInPool(meal)));
	const selected = $derived(
		shown.find(({ id }) => id === selectedId) ??
			(selectedId ? (cookOf(meals, selectedId) ?? null) : null)
	);
	const heading = $derived(
		mode === 'multi-day' ? weekHeading(anchorDate, now, 'sunday') : monthHeading(anchorDate)
	);
	const clock = $derived(
		new Intl.DateTimeFormat('en-GB', {
			weekday: 'long',
			hour: '2-digit',
			minute: '2-digit'
		}).format(now)
	);
	const openBatches = $derived(
		meals.filter(
			(meal) => meal.batch?.role === 'cook' && meal.date && waiting(meals, meal.batch.id) > 0
		)
	);

	const commit = (next: Meal[], text = '') => {
		if (next === meals) return;
		history = [...history, { meals, now }];
		meals = next;
		notice = text;
	};
	const undo = () => {
		const last = history.at(-1);
		if (!last) return;
		history = history.slice(0, -1);
		({ meals, now } = last);
		notice = '';
	};
	const start = (id: string) => {
		situationId = id;
		({ now } = situation);
		meals = situation.meals();
		history = [];
		notice = '';
		open = null;
		anchorDate = dateFromKey(sunday);
	};
	const nextEvening = () => {
		history = [...history, { meals, now }];
		const tonight = new Date(now.getFullYear(), now.getMonth(), now.getDate(), eveningHour, 30);
		now = now < tonight ? tonight : addDays(tonight, 1);
		notice = '';
	};

	const drag = new MealDrag(
		() => shown,
		(meal, target) => {
			const batchId = batchOf(meal);
			if (target.kind === 'date' && !canDrop(meals, meal, target.date, today)) return;
			const known = [meal.date, target.kind === 'date' ? target.date : undefined];
			const next = drop(meals, meal, target);
			const isCook = meal.batch?.role === 'cook';
			commit(next, batchId ? sideEffects(meals, next, batchId, isCook ? [] : known) : '');
		}
	);
	/** One dinner's worth leaves the stack at a time. */
	const carried = $derived(
		drag.meal?.batch?.stack
			? {
					...drag.meal,
					servingsPlanned: Math.min(rules.usualPortions, drag.meal.servingsPlanned ?? 0),
					batch: { ...drag.meal.batch, stack: false }
				}
			: drag.meal
	);
	const dropTarget = $derived(
		drag.meal && drag.target?.kind === 'date' && !canDrop(meals, drag.meal, drag.target.date, today)
			? null
			: drag.target
	);
	setScheduleContext({
		now: () => now,
		inPage: false,
		get landedMealId() {
			return drag.landedMealId;
		},
		isClosed: (date) => Boolean(drag.meal && !canDrop(meals, drag.meal, date, today)),
		takeOut: (date) => takeOutOn(meals, date, today)
	});

	/** The meal or batch the sheet is about, as it is stored. */
	const sheetCook = () => {
		const id = selected && batchOf(selected);
		return (id && cookOf(meals, id)) || meals.find((meal) => meal.id === selected?.id);
	};
	const made = (portions: number) => {
		const cook = sheetCook();
		if (!cook) return;
		const next = setMade(meals, cook.id, portions);
		commit(next, sideEffects(meals, next, cook.batch?.id ?? cook.id));
	};
	const setDay = (date: string, portions: number) => {
		const cook = sheetCook();
		const id = cook?.batch?.id;
		if (!cook || !id) return;
		const there =
			cook.date === date ? cook : leftoversOf(meals, id).find((portion) => portion.date === date);
		const next = there ? setPortions(meals, there.id, portions) : addOn(meals, id, date, portions);
		if (selected && selected.id !== cook.id && !next.some((meal) => meal.id === selected.id))
			selectedId = cook.id;
		commit(
			next,
			sideEffects(meals, next, id, [date]).replace(/\S+ portions? ha(s|ve) no day yet\./, '')
		);
	};
	const fill = (id: string) => {
		const next = fillFreeDays(meals, id, today);
		const title = cookOf(meals, id)?.title;
		if (next === meals) notice = `No free days in the week after cooking ${title}.`;
		else {
			const left = waiting(next, id);
			commit(
				next,
				`${sideEffects(meals, next, id)}${left ? ` ${count(left)} left on the tray.` : ''}`
			);
		}
	};
	const moveCooking = (date: string) => {
		const cook = sheetCook();
		if (!cook) return;
		const next = drop(meals, cook, { kind: 'date', date, index: 0 });
		commit(next, cook.batch ? sideEffects(meals, next, cook.batch.id) : '');
	};

	const select = (meal: Meal) => {
		selectedId = meal.batch?.stack ? batchOf(meal)! : meal.id;
		if (meal.batch?.stack) selectedId = cookOf(meals, batchOf(meal)!)!.id;
		open = 'sheet';
	};
	const checkIn = (meal: Meal) => {
		selectedId = meal.id;
		open = meal.batch?.role === 'leftover' ? 'leftover' : 'cook';
	};
	const saveCooking = (
		{ meal, cooked, verdict, cookTime, reason }: MealCheckInPayload,
		portionsMade: number,
		eaten: number
	) => {
		const id = meal.batch?.id;
		if (!cooked) {
			const next = skipCooking(meals, meal.id, reason);
			const effects = id ? sideEffects(meals, next, id) : '';
			commit(next, `${effects} ${meal.title} is back on the tray, to cook another day.`.trim());
			return;
		}
		let next = meals;
		if (id) next = setPortions(setMade(next, meal.id, portionsMade), meal.id, eaten);
		const effects = id ? sideEffects(meals, next, id) : '';
		next = next.map((candidate) =>
			candidate.id === meal.id
				? {
						...candidate,
						status: 'cooked',
						latestVerdict: verdict,
						latestCheckIn: { verdict, cookTime, reason }
					}
				: candidate
		);
		commit(next, `${effects} ${id ? storage(next, id) : ''}`.trim());
	};

	/** Portions that are ready come before anything that needs cooking. */
	const ready = $derived(
		openBatches
			.filter((cook) => addDate && addDate >= cook.date! && addDate >= today)
			.map((cook): RecipeMenuItem => ({
				...demoRecipes[0]!,
				id: `ready:${cook.batch!.id}`,
				title: cook.title,
				sourceSiteName: `${count(waiting(meals, cook.batch!.id))} on the tray, no cooking`,
				timesCooked: 1000
			}))
	);
	const add = (recipe: RecipeMenuItem) => {
		open = null;
		if (recipe.id.startsWith('ready:') && addDate) {
			const id = recipe.id.slice('ready:'.length);
			commit(addOn(meals, id, addDate, Math.min(rules.usualPortions, waiting(meals, id))));
			return;
		}
		const meal = mealFromRecipe(recipe, freshId('added'), addDate);
		commit([...meals, meal]);
		drag.landedMealId = meal.id;
	};
	const planOn = (date?: string) => {
		addDate = date;
		open = 'add';
	};
	const openIs = (name: typeof open) => open === name;
	const calendar = $derived({
		plannedMeals: planned,
		draggingMealId: drag.meal?.id,
		draggedMeal: carried,
		dropTarget,
		onaddmeal: planOn,
		onpick: drag.start,
		onselect: select,
		oncheckin: checkIn
	});
</script>

<svelte:head><title>Prototype: cook once, eat for days</title></svelte:head>
<svelte:window
	onpointerdown={drag.startSecondaryScroll}
	onpointermove={drag.move}
	onpointerup={drag.stop}
	onpointercancel={drag.stop}
/>

<div
	class="@container/dashboard-main flex h-svh flex-col overflow-hidden bg-background text-foreground"
	class:select-none={drag.meal}
>
	<!-- The strip is part of the prototype, not of the design. -->
	<aside
		aria-label="Prototype controls"
		class="flex shrink-0 flex-wrap items-center gap-x-1 gap-y-1 bg-foreground px-3 md:gap-x-3 py-1.5 text-sm text-background"
	>
		<select
			aria-label="Start from"
			value={situationId}
			class="h-9 max-w-[13rem] min-w-0 flex-1 truncate rounded-lg border-background/30 bg-transparent py-0 pr-8 pl-2.5 text-sm font-semibold"
			onchange={(event) => start(event.currentTarget.value)}
		>
			{#each situations as { id, name } (id)}
				<option value={id} class="bg-background text-foreground">{name}</option>
			{/each}
		</select>
		<p class="order-last w-full text-[0.8125rem] leading-snug md:order-none md:w-auto md:flex-1">
			{situation.hint}
		</p>
		<div class="ml-auto flex items-center gap-1">
			<span class="hidden whitespace-nowrap tabular-nums sm:inline">{clock}</span>
			<button type="button" class="strip" onclick={nextEvening}>Next evening</button>
			<button type="button" class="strip" onclick={() => start(situationId)}>Reset</button>
		</div>
	</aside>

	<ScheduleHeader
		{mode}
		{heading}
		menu={false}
		showStepControls={mode !== 'daily'}
		onmodechange={(next) => (mode = next)}
		onprevious={() =>
			(anchorDate = mode === 'multi-day' ? addDays(anchorDate, -step) : addMonths(anchorDate, -1))}
		onnext={() =>
			(anchorDate = mode === 'multi-day' ? addDays(anchorDate, step) : addMonths(anchorDate, 1))}
		ontoday={() => (anchorDate = startOfDay(now))}
	/>

	<div class="relative min-h-0 flex-1">
		{#if mode === 'daily'}
			<ContinuousSchedule {...calendar} startDate={anchorDate} />
		{:else if mode === 'multi-day'}
			<MultiDaySchedule
				{...calendar}
				{anchorDate}
				weekStartsOn="sunday"
				onanchordatechange={(date) => (anchorDate = startOfDay(date))}
				onvisibledaycountchange={(days) => (step = days)}
			/>
		{:else}
			<MonthSchedule
				{...calendar}
				{anchorDate}
				weekStartsOn="sunday"
				onanchordatechange={(date) => (anchorDate = startOfDay(date))}
				onselectdate={(date) => {
					anchorDate = startOfDay(date);
					mode = 'daily';
				}}
			/>
		{/if}
		<div
			role="status"
			class="pointer-events-none absolute inset-x-3 bottom-3 z-50 flex justify-center"
		>
			{#if notice}
				<div
					class="pointer-events-auto flex max-w-xl items-center gap-2 rounded-3xl bg-foreground py-1.5 pr-1.5 pl-5 text-sm font-medium text-background shadow-lg"
				>
					<span class="py-1 text-pretty">{notice}</span>
					{#if history.length}
						<button
							type="button"
							class="inline-flex h-10 shrink-0 items-center gap-1.5 rounded-full px-3.5 font-semibold hover:bg-background/15"
							onclick={undo}><UndoIcon class="size-4" /> Undo</button
						>
					{/if}
				</div>
			{/if}
		</div>
	</div>

	<MealPool
		meals={pool}
		draggingMealId={drag.meal?.batch?.stack ? undefined : drag.meal?.id}
		draggedMeal={carried}
		{dropTarget}
		onaddmeal={() => planOn()}
		onpick={drag.start}
		onselect={select}
		action={openBatches.length ? fillButton : undefined}
	/>
</div>

{#snippet fillButton()}
	<button
		type="button"
		class="on-salmon h-10 rounded-full bg-white px-4 text-sm font-semibold whitespace-nowrap text-[var(--brand-salmon)]"
		onclick={() => fill(openBatches[0]!.batch!.id)}>Fill free days</button
	>
{/snippet}

<MealDragOverlay {drag} />

<BatchSheet
	bind:open={() => openIs('sheet'), (value) => (open = value ? 'sheet' : null)}
	{meals}
	meal={selected}
	{today}
	canCheckIn={Boolean(selected && mealCanCheckIn(selected, now))}
	onmade={made}
	onday={setDay}
	onfill={() => {
		const id = selected && batchOf(selected);
		if (id) fill(id);
	}}
	onmove={moveCooking}
	oncheckin={() => selected && checkIn(selected)}
/>
<CookCheckIn
	bind:open={() => openIs('cook'), (value) => (open = value ? 'cook' : null)}
	meal={selected}
	onsubmit={saveCooking}
/>
<LeftoverCheckIn
	bind:open={() => openIs('leftover'), (value) => (open = value ? 'leftover' : null)}
	meal={selected}
	max={(selected?.servingsPlanned ?? 1) + (selected?.batch ? waiting(meals, selected.batch.id) : 0)}
	onsubmit={(outcome, portions) => {
		if (!selected?.batch) return;
		const next = checkInLeftover(meals, selected.id, outcome, portions);
		commit(next, sideEffects(meals, next, selected.batch.id, [selected.date]));
	}}
/>
<AddMealDialog
	bind:open={() => openIs('add'), (value) => (open = value ? 'add' : null)}
	date={addDate}
	recipes={[...ready, ...demoRecipes]}
	onexisting={add}
	onnewrecipe={(title) => add({ ...demoRecipes[0]!, id: 'custom', title })}
/>

<style>
	.strip {
		height: 2.25rem;
		border-radius: 0.5rem;
		padding-inline: 0.6rem;
		font-weight: 600;
		white-space: nowrap;
	}
	.strip:hover {
		background: color-mix(in oklab, var(--background) 18%, transparent);
	}
</style>
