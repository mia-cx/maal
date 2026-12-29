<script lang="ts" module>
	import { importOnline } from '$lib/import-online.js';

	// Out here, so that coming back to the plan without a connection finds what was loaded before.
	const importPreview = importOnline(() => import('./meal-preview-dialog.svelte'));
	const importDialogs = importOnline(async () => {
		const [add, edit, checkIn] = await Promise.all([
			import('./add-meal-dialog.svelte'),
			import('$lib/components/menu/recipe-edit-sheet.svelte'),
			import('./meal-check-in-dialog.svelte')
		]);
		return { AddMeal: add.default, RecipeEdit: edit.default, CheckIn: checkIn.default };
	});
</script>

<script lang="ts">
	import type { UnfinishedMeal } from '$lib/client/local/unfinished.js';
	import * as m from '$lib/paraglide/messages';
	import { afterPaint } from '$lib/after-paint';
	import { errorText } from '$lib/readable-error';
	import { untrack, type ComponentProps } from 'svelte';
	import { keyboardShortcut } from '$lib/actions/keyboard-shortcut';
	import UnreadableRecordsNotice from '$lib/components/unreadable-records-notice.svelte';
	import { createDraftRecipe } from '$lib/menu/recipe-draft.js';
	import type { MeasurePreferences } from '$lib/taxonomy/preferences.js';
	import { intoView } from '$lib/components/into-view.js';
	import NoticeStrip from '$lib/components/notice-strip.svelte';
	import ContinuousSchedule from './continuous-schedule.svelte';
	import type { PictureChoice, RecipeMenuItem } from '$lib/menu/menu-types.js';
	import { MealDrag } from './meal-drag.svelte.js';
	import MealDragOverlay from './meal-drag-overlay.svelte';
	import MealPool from './meal-pool.svelte';
	import MonthSchedule from './month-schedule.svelte';
	import MultiDaySchedule from './multi-day-schedule.svelte';
	import ScheduleHeader from './schedule-header.svelte';
	import { setScheduleContext } from './schedule-context.js';
	import {
		addDays,
		addMonths,
		dateFromKey,
		dateKey,
		monthHeading,
		startOfDay,
		weekHeading
	} from './schedule-date.js';
	import { moveMealToDropTarget } from './schedule-dnd.js';
	import { cardDirectionByKey, focusMealCard } from './schedule-keyboard.js';
	import { isMealInPool, sortMealPool } from './schedule-ordering.js';
	import type { MealRange } from './schedule-ranges.js';
	import type {
		DailyScrollState,
		HouseholdMember,
		Meal,
		MealAddHandler,
		MealCheckInHandler,
		MealCheckInPayload,
		MealDropTarget,
		MealPickHandler,
		ScheduleMode
	} from './schedule-types.js';

	type ScheduleUiSnapshot = {
		scheduleMode: ScheduleMode;
		scheduleAnchorDate: string;
		dailyScroll: DailyScrollState | null;
	};

	let {
		meals: incomingMeals = [],
		mealsRead = true,
		recipes = [],
		weekStartsOn = 'monday',
		householdTimeZone,
		currentUserId,
		householdMembers = [],
		unitPreferences,
		initialUiState,
		readOnly = false,
		error: loadError = null,
		pictureError = null,
		unreadable = {},
		onplanrecipe,
		onmealchange,
		onmealsreorder,
		onmealdelete,
		onmealcheckin,
		onmealopen,
		oncreaterecipe,
		onimporturl,
		onupload,
		onloadedrangechange,
		onuistatechange,
		unfinishedMeal = null,
		onkeepmeal
	}: {
		meals?: Meal[];
		/** False while the route still reads the first `meals`. */
		mealsRead?: boolean;
		/** Null until they are read. */
		recipes?: RecipeMenuItem[] | null;
		weekStartsOn?: 'sunday' | 'monday';
		householdTimeZone?: string;
		currentUserId?: string;
		householdMembers?: HouseholdMember[];
		/** Null until they are read. A meal opens once its amounts can show in the right units. */
		unitPreferences?: MeasurePreferences | null;
		initialUiState: ScheduleUiSnapshot;
		/** The person may look at the plan and open its meals, and change nothing. */
		readOnly?: boolean;
		/** A local read or write failure owned by the route, shown in the schedule notice bar. */
		error?: string | null;
		/** Why a photo did not reach its recipe, which was saved before the photo was ready. */
		pictureError?: string | null;
		/** How many damaged records the route left out of `meals` and `recipes`. */
		unreadable?: ComponentProps<typeof UnreadableRecordsNotice>;
		onplanrecipe?: (recipe: RecipeMenuItem, date?: string) => Promise<Meal>;
		onmealchange?: (meal: Meal, previous?: Meal) => void | Promise<void>;
		/** Drag gesture touching several meals: one call so the route can commit it atomically. */
		onmealsreorder?: (moves: { meal: Meal; previous?: Meal }[]) => void | Promise<void>;
		onmealdelete?: (meal: Meal) => void | Promise<void>;
		onmealcheckin?: (payload: MealCheckInPayload) => Promise<Meal>;
		/** The person opened a meal's preview. */
		onmealopen?: (meal: Meal) => void;
		oncreaterecipe?: (
			recipe: RecipeMenuItem,
			picture: PictureChoice,
			date?: string
		) => Promise<Meal>;
		onimporturl?: (url: string, date?: string) => Promise<Meal>;
		/** Stores a photo for a new recipe and returns the value the recipe keeps for it. */
		onupload?: (file: File) => Promise<string>;
		onloadedrangechange?: (range: MealRange) => void;
		onuistatechange?: (state: ScheduleUiSnapshot) => void | Promise<void>;
		/** A search for a meal to add that someone left to look at the plans. It opens again at the start. */
		unfinishedMeal?: UnfinishedMeal | null;
		/** Stores an open search for that. */
		onkeepmeal?: (meal: UnfinishedMeal) => Promise<void>;
	} = $props();

	const startingUiState = untrack(() => initialUiState);
	const mealAtStart = untrack(() => unfinishedMeal);
	// The stored meals, overwritten optimistically by drags and sheet edits until the next emission.
	let scheduleMeals = $derived<Meal[]>([...incomingMeals]);
	let selectedMealId = $state<string | null>(null);
	let mode = $state<ScheduleMode>(startingUiState.scheduleMode);
	/** Follows `mode` once the header shows it, because a view takes a slow computer a while to draw. */
	let drawnMode = $state<ScheduleMode>(startingUiState.scheduleMode);
	let anchorDate = $state(dateFromKey(startingUiState.scheduleAnchorDate));
	let dailyScroll = $state<DailyScrollState | null>(startingUiState.dailyScroll);
	let multiDayStep = $state(7);
	let todaySignal = $state(0);
	let dayNavigationSignal = $state(0);
	let previewOpen = $state(false);
	let checkInOpen = $state(false);
	let checkInMeal = $state<Meal | null>(null);
	let addMealOpen = $state(mealAtStart !== null);
	let addMealDate = $state<string | undefined>(mealAtStart?.date);
	let addMealQuery = $state(mealAtStart?.query ?? '');
	let addMealBusy = $state(false);
	let addMealError = $state<string | null>(null);
	let recipeEditorOpen = $state(false);
	let draftRecipe = $state<RecipeMenuItem | null>(null);
	let mealWriteError = $state<string | null>(null);
	let renderedMealRangeKey = '';

	const mealPool = $derived(sortMealPool(scheduleMeals.filter(isMealInPool)));
	const plannedMeals = $derived(scheduleMeals.filter((meal) => !isMealInPool(meal)));
	const selectedMeal = $derived(scheduleMeals.find((meal) => meal.id === selectedMealId) ?? null);
	const showStepControls = $derived(mode === 'multi-day' || mode === 'monthly');
	const heading = $derived(
		mode === 'multi-day'
			? weekHeading(anchorDate, new Date(), weekStartsOn)
			: monthHeading(mode === 'daily' && dailyScroll ? dateFromKey(dailyScroll.date) : anchorDate)
	);
	const notice = $derived(mealWriteError ?? loadError);

	/** What a tap on a meal opens. Its code loads while the route reads the meals. */
	let Preview = $state.raw<(typeof import('./meal-preview-dialog.svelte'))['default'] | null>(null);
	void importPreview().then((preview) => (Preview = preview.default));

	/** They carry the recipe editor, so they load after the meals are there. */
	let dialogs = $state.raw<Awaited<ReturnType<typeof importDialogs>> | null>(null);
	const loadDialogs = async () => {
		dialogs = await importDialogs();
	};
	// Someone can be faster than the meals. The dialog then opens as soon as it is there.
	$effect(() => {
		if ((mealsRead && Preview) || addMealOpen || checkInOpen) void loadDialogs();
	});

	const scheduleModeByKey: Record<string, ScheduleMode> = {
		d: 'daily',
		w: 'multi-day',
		m: 'monthly'
	};
	const scheduleShortcutCombos = [
		'ArrowLeft',
		'ArrowRight',
		'ArrowUp',
		'ArrowDown',
		'h',
		'j',
		'k',
		'l',
		'd',
		'w',
		'm'
	].map((key) => ({ key, meta: false, ctrl: false, alt: false }));

	const clearDailyScroll = () => {
		dailyScroll = null;
	};

	const moveByDay = (dayDelta: number) => {
		anchorDate = startOfDay(addDays(anchorDate, dayDelta));
		dayNavigationSignal += 1;
		if (mode === 'daily') clearDailyScroll();
	};

	const moveByMonthRow = (rowDelta: number): boolean => {
		if (mode !== 'monthly') return false;
		anchorDate = startOfDay(addDays(anchorDate, rowDelta * 7));
		return true;
	};

	const handleScheduleShortcut = (event: KeyboardEvent) => {
		const activeMealCard =
			event.target instanceof Element
				? event.target.closest<HTMLElement>('[data-meal-card-id]')
				: null;
		const cardDirection =
			cardDirectionByKey[event.key] ?? cardDirectionByKey[event.key.toLowerCase()];
		if (activeMealCard && cardDirection) {
			event.preventDefault();
			focusMealCard(activeMealCard, cardDirection);
			return;
		}
		if (event.key === 'ArrowLeft' || event.key.toLowerCase() === 'h') {
			event.preventDefault();
			moveByDay(-1);
			return;
		}
		if (event.key === 'ArrowRight' || event.key.toLowerCase() === 'l') {
			event.preventDefault();
			moveByDay(1);
			return;
		}
		if (event.key === 'ArrowUp' || event.key.toLowerCase() === 'k') {
			if (moveByMonthRow(-1)) event.preventDefault();
			return;
		}
		if (event.key === 'ArrowDown' || event.key.toLowerCase() === 'j') {
			if (moveByMonthRow(1)) event.preventDefault();
			return;
		}
		const nextMode = scheduleModeByKey[event.key.toLowerCase()];
		if (nextMode && nextMode !== mode) {
			event.preventDefault();
			mode = nextMode;
		}
	};

	const previous = () => {
		anchorDate =
			mode === 'multi-day' ? addDays(anchorDate, -multiDayStep) : addMonths(anchorDate, -1);
	};
	const next = () => {
		anchorDate =
			mode === 'multi-day' ? addDays(anchorDate, multiDayStep) : addMonths(anchorDate, 1);
	};
	const todayKey = (): string => {
		if (!householdTimeZone) return dateKey(new Date());
		const parts = Object.fromEntries(
			new Intl.DateTimeFormat('en-CA', {
				timeZone: householdTimeZone,
				year: 'numeric',
				month: '2-digit',
				day: '2-digit'
			})
				.formatToParts(new Date())
				.map(({ type, value }) => [type, value])
		);
		return `${parts.year}-${parts.month}-${parts.day}`;
	};
	const today = () => {
		anchorDate = dateFromKey(todayKey());
		clearDailyScroll();
		todaySignal += 1;
	};
	const openDay = (date: Date) => {
		anchorDate = startOfDay(date);
		clearDailyScroll();
		mode = 'daily';
		// At once, or the month would first scroll to the day.
		drawnMode = 'daily';
	};
	$effect(() => {
		const chosen = mode;
		if (chosen !== drawnMode) return afterPaint(() => (drawnMode = chosen));
	});
	const updateDailyScroll = (scrollState: DailyScrollState) => {
		dailyScroll = scrollState;
	};
	const updateVisibleAnchor = (date: Date) => {
		anchorDate = startOfDay(date);
	};
	const updateRenderedMealRange = (range: MealRange) => {
		const key = `${range.start}:${range.end}`;
		if (key === renderedMealRangeKey) return;
		renderedMealRangeKey = key;
		onloadedrangechange?.(range);
	};

	const replaceMeal = (nextMeal: Meal) => {
		scheduleMeals = scheduleMeals.map((meal) => (meal.id === nextMeal.id ? nextMeal : meal));
		if (checkInMeal?.id === nextMeal.id) checkInMeal = nextMeal;
	};

	const planAndPreview = async (recipe: RecipeMenuItem, date = addMealDate) => {
		if (!onplanrecipe) return;
		addMealBusy = true;
		addMealError = null;
		try {
			const meal = await onplanrecipe(recipe, date);
			scheduleMeals = [...scheduleMeals.filter((candidate) => candidate.id !== meal.id), meal];
			selectedMealId = meal.id;
			previewOpen = true;
			addMealOpen = false;
			addMealDate = undefined;
		} catch (error) {
			addMealError = errorText(error, m.menu_could_not_add_that_recipe());
		} finally {
			addMealBusy = false;
		}
	};

	const previewMeal = (meal: Meal) => {
		selectedMealId = meal.id;
		previewOpen = true;
		onmealopen?.(meal);
	};
	const openMealCheckIn = (meal: Meal) => {
		checkInMeal = meal;
		checkInOpen = true;
	};
	const saveMealCheckIn = async (payload: MealCheckInPayload) => {
		if (!onmealcheckin) return;
		replaceMeal(await onmealcheckin(payload));
	};
	const createMeal = (date?: string) => {
		addMealDate = date;
		addMealError = null;
		addMealOpen = true;
	};
	/** Keeps the day and the search for when someone comes back from the plans. */
	const keepMeal = async (): Promise<boolean> => {
		addMealError = null;
		try {
			await onkeepmeal?.({ date: addMealDate, query: addMealQuery });
			return true;
		} catch (error) {
			addMealError = errorText(error, m.plan_meal_not_saved());
			return false;
		}
	};
	const createRecipeFromTitle = (title: string) => {
		draftRecipe = createDraftRecipe(() => crypto.randomUUID(), title);
		addMealOpen = false;
		recipeEditorOpen = true;
	};
	/** Rejects when it could not be saved, so the recipe editor stays open and says why. */
	const saveDraftRecipe = async (recipe: RecipeMenuItem, picture: PictureChoice) => {
		if (!oncreaterecipe) return;
		const meal = await oncreaterecipe(recipe, picture, addMealDate);
		scheduleMeals = [...scheduleMeals.filter(({ id }) => id !== meal.id), meal];
		selectedMealId = meal.id;
		previewOpen = true;
		draftRecipe = null;
	};
	const importRecipeFromUrl = async (url: string) => {
		if (!onimporturl) {
			addMealError = m.menu_url_import_requires_plan();
			return;
		}
		addMealBusy = true;
		addMealError = null;
		try {
			const meal = await onimporturl(url, addMealDate);
			scheduleMeals = [...scheduleMeals, meal];
			selectedMealId = meal.id;
			previewOpen = true;
			addMealOpen = false;
		} catch (error) {
			addMealError = errorText(error, m.menu_recipe_not_imported());
		} finally {
			addMealBusy = false;
		}
	};

	/** Puts the stored meals back on screen after a failed local write and says why. */
	const rollBackMealWrite = (error: unknown) => {
		scheduleMeals = [...incomingMeals];
		mealWriteError = errorText(error, m.plan_meal_not_saved());
	};
	const dropMeal = async (draggedMeal: Meal, target: MealDropTarget) => {
		const previousById = new Map(scheduleMeals.map((meal) => [meal.id, meal]));
		const nextMeals = moveMealToDropTarget(scheduleMeals, draggedMeal, target);
		const changed = nextMeals.filter((meal) => {
			const before = previousById.get(meal.id);
			return (
				before &&
				(before.date !== meal.date ||
					before.time !== meal.time ||
					before.sortOrder !== meal.sortOrder)
			);
		});
		scheduleMeals = nextMeals;
		try {
			if (onmealsreorder) {
				await onmealsreorder(
					changed.map((meal) => ({ meal, previous: previousById.get(meal.id) }))
				);
			} else {
				for (const meal of changed) await onmealchange?.(meal, previousById.get(meal.id));
			}
			mealWriteError = null;
		} catch (error) {
			rollBackMealWrite(error);
		}
	};
	const drag = new MealDrag(
		() => scheduleMeals,
		(meal, target) => void dropMeal(meal, target)
	);
	/** The controls that change the plan show only where they get a handler. */
	const edits = $derived<{
		onaddmeal?: MealAddHandler;
		onpick?: MealPickHandler;
		oncheckin?: MealCheckInHandler;
	}>(readOnly ? {} : { onaddmeal: createMeal, onpick: drag.start, oncheckin: openMealCheckIn });
	setScheduleContext({
		now: () => new Date(),
		inPage: false,
		get landedMealId() {
			return drag.landedMealId;
		}
	});

	/**
	 * The editor waits for these two and shows a failure itself. Nothing changes on screen before the
	 * write worked: a new or restored meal would replace what someone typed.
	 */
	const saveMealChange = async (meal: Meal) => {
		const stored = incomingMeals;
		await onmealchange?.(
			meal,
			scheduleMeals.find(({ id }) => id === meal.id)
		);
		// The stored meals may already hold the change, and then they are newer than this one.
		if (stored === incomingMeals) replaceMeal(meal);
		mealWriteError = null;
	};
	const removeMeal = async (meal: Meal) => {
		await onmealdelete?.(meal);
		scheduleMeals = scheduleMeals.filter(({ id }) => id !== meal.id);
		selectedMealId = null;
		mealWriteError = null;
	};

	$effect(() => {
		void onuistatechange?.({
			scheduleMode: mode,
			scheduleAnchorDate: dateKey(anchorDate),
			dailyScroll
		});
	});
</script>

<svelte:window
	onpointerdown={drag.startSecondaryScroll}
	onpointermove={drag.move}
	onpointerup={drag.stop}
	onpointercancel={drag.stop}
/>

<section
	use:keyboardShortcut={{
		target: 'window',
		bindings: [
			{
				id: 'schedule.navigate',
				combo: scheduleShortcutCombos,
				preventDefault: false,
				ignoreRepeat: false,
				handler: handleScheduleShortcut
			}
		]
	}}
	class="flex h-full min-h-[30rem] min-w-0 flex-col overflow-hidden bg-background text-foreground"
	class:select-none={drag.meal}
>
	<ScheduleHeader
		{mode}
		{heading}
		{showStepControls}
		onmodechange={(nextMode) => (mode = nextMode)}
		onprevious={previous}
		onnext={next}
		ontoday={today}
	/>

	{#if notice}
		<NoticeStrip><p>{notice}</p></NoticeStrip>
	{/if}
	{#if pictureError}
		<div class="shrink-0" {@attach intoView}>
			<NoticeStrip role="alert"><p>{pictureError}</p></NoticeStrip>
		</div>
	{/if}
	<UnreadableRecordsNotice {...unreadable} />

	<div class="min-h-0 min-w-0 flex-1 overflow-hidden">
		{#if drawnMode === 'daily'}
			<ContinuousSchedule
				{plannedMeals}
				startDate={anchorDate}
				{todaySignal}
				{dayNavigationSignal}
				{dailyScroll}
				draggingMealId={drag.meal?.id}
				draggedMeal={drag.meal}
				dropTarget={drag.target}
				{...edits}
				onselect={previewMeal}
				onscrollstatechange={updateDailyScroll}
				onloadedrangechange={updateRenderedMealRange}
			/>
		{:else if drawnMode === 'multi-day'}
			<MultiDaySchedule
				{plannedMeals}
				{anchorDate}
				{weekStartsOn}
				{dayNavigationSignal}
				onvisibledaycountchange={(dayCount) => (multiDayStep = dayCount)}
				draggingMealId={drag.meal?.id}
				draggedMeal={drag.meal}
				dropTarget={drag.target}
				{...edits}
				onselect={previewMeal}
				onanchordatechange={updateVisibleAnchor}
				onloadedrangechange={updateRenderedMealRange}
			/>
		{:else}
			<MonthSchedule
				{plannedMeals}
				{anchorDate}
				{weekStartsOn}
				draggingMealId={drag.meal?.id}
				draggedMeal={drag.meal}
				dropTarget={drag.target}
				{...edits}
				onselect={previewMeal}
				onselectdate={openDay}
				onanchordatechange={updateVisibleAnchor}
				onloadedrangechange={updateRenderedMealRange}
			/>
		{/if}
	</div>

	<MealPool
		meals={mealPool}
		{mealsRead}
		draggingMealId={drag.meal?.id}
		draggedMeal={drag.meal}
		dropTarget={drag.target}
		onaddmeal={edits.onaddmeal}
		onpick={edits.onpick}
		onselect={previewMeal}
	/>
	<MealDragOverlay {drag} />
	{#if Preview}
		<Preview
			bind:open={() => previewOpen && unitPreferences !== null, (opened) => (previewOpen = opened)}
			meal={selectedMeal}
			{householdMembers}
			unitPreferences={unitPreferences ?? undefined}
			{weekStartsOn}
			onmealchange={readOnly ? undefined : saveMealChange}
			onmealdelete={readOnly ? undefined : removeMeal}
		/>
	{/if}
	{#if dialogs}
		<dialogs.AddMeal
			bind:open={addMealOpen}
			bind:query={addMealQuery}
			onleave={keepMeal}
			{recipes}
			busy={addMealBusy}
			error={addMealError}
			onexisting={(recipe) => void planAndPreview(recipe)}
			onnewrecipe={createRecipeFromTitle}
			onurl={importRecipeFromUrl}
		/>
		<dialogs.RecipeEdit
			bind:open={recipeEditorOpen}
			recipe={draftRecipe}
			onsaved={saveDraftRecipe}
			{onupload}
		/>
		<dialogs.CheckIn
			bind:open={checkInOpen}
			meal={checkInMeal}
			{currentUserId}
			onsubmit={saveMealCheckIn}
		/>
	{/if}
</section>
