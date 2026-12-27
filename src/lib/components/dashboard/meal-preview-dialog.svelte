<script lang="ts">
	import * as m from '$lib/paraglide/messages';
	import { getLocale } from '$lib/paraglide/runtime';
	import { errorText } from '$lib/readable-error';
	import * as Button from '$lib/components/ui/button';
	import * as Calendar from '$lib/components/ui/calendar';
	import * as Dialog from '$lib/components/ui/dialog';
	import * as Sheet from '$lib/components/ui/sheet';
	import DeleteConfirmDialog from '$lib/components/delete-confirm-dialog.svelte';
	import { keyboardShortcut } from '$lib/actions/keyboard-shortcut';
	import { Input } from '$lib/components/ui/input';
	import * as Popover from '$lib/components/ui/popover';
	import { Badge } from '$lib/components/ui/badge';
	import CalendarDaysIcon from '@lucide/svelte/icons/calendar-days';
	import SearchCombobox, {
		type SearchComboboxOption
	} from '$lib/components/ui/search-combobox.svelte';
	import { parseDate, type DateValue } from '@internationalized/date';
	import { Dialog as DialogPrimitive } from 'bits-ui';
	import MealIngredients from './meal-ingredients.svelte';
	import MealPlate from './meal-plate.svelte';
	import { formatMinutes } from './meal-time';
	import { IsMobile } from '$lib/hooks/is-mobile.svelte.js';
	import { displayIngredients } from '$lib/recipes/ingredient-display';
	import { convertInstructionTemperatures } from '$lib/recipes/instruction-temperatures';
	import { emptyTaxonomyPreferences, type MeasurePreferences } from '$lib/taxonomy/preferences';
	import { familiarityLabels } from './meal-labels';
	import type { WeekStartsOn } from './schedule-date';
	import type { HouseholdMember, Meal } from './schedule-types';

	const fallbackDurationMinutes = 30;

	let {
		meal,
		open = $bindable(false),
		householdMembers = [],
		onmealchange,
		onmealdelete,
		unitPreferences = emptyTaxonomyPreferences(),
		weekStartsOn = 'monday'
	}: {
		meal: Meal | null;
		open?: boolean;
		householdMembers?: HouseholdMember[];
		/**
		 * Without it, the meal can be read and scaled, but not changed. When it rejects, the editor
		 * stays open with what was typed, and says why.
		 */
		onmealchange?: (meal: Meal) => unknown;
		onmealdelete?: (meal: Meal) => unknown;
		unitPreferences?: MeasurePreferences;
		weekStartsOn?: WeekStartsOn;
	} = $props();

	let lastMealId = $state<string | null>(null);
	let lastMealSignature = $state('');
	let wasOpen = $state(false);
	let scheduledDate = $state('');
	let scheduledDateValue = $state<DateValue | undefined>();
	/** What is typed as the start time, until it is a whole time and moves the eating time. */
	let startCookingDraft = $state<string | null>(null);
	let startEatingTime = $state('');
	let titleDraft = $state('');
	let descriptionDraft = $state('');
	let cookTimeDraft = $state('30');
	let cookTimeEdited = $state(false);
	let servings = $state(1);
	let plannedCookDraft = $state('');
	let scheduleEditorOpen = $state(false);
	/** Below the `sm` breakpoint. */
	const narrow = new IsMobile(640);
	let deleteConfirmOpen = $state(false);
	let saving = false;
	let saveError = $state<string | null>(null);
	let heroElement = $state<HTMLElement>();
	let previewViewportHeight = $state(0);
	let heroHeight = $state(0);

	const customMeal = $derived(Boolean(meal && !meal.userRecipeId));
	const recipeServings = $derived(meal?.baseServings ?? meal?.servingsPlanned ?? 1);
	const ingredients = $derived(
		displayIngredients(meal?.ingredients ?? [], {
			preferences: unitPreferences,
			language: meal?.recipeLanguage ?? null,
			scale: recipeServings > 0 ? servings / recipeServings : 1
		})
	);
	const instructions = $derived(
		(meal?.instructions ?? []).map((instruction) =>
			convertInstructionTemperatures(instruction, unitPreferences)
		)
	);
	const cookTimeMinutes = $derived(
		meal?.cookTimeMinutes ?? meal?.adjustedCookTimeMinutes ?? fallbackDurationMinutes
	);
	const adjustedCookTimeMinutes = $derived(meal?.adjustedCookTimeMinutes ?? cookTimeMinutes);
	const plannedCookName = $derived(
		householdMembers.find((member) => member.userId === plannedCookDraft)?.name ??
			(plannedCookDraft ? m.plan_unknown_cook() : m.plan_unassigned())
	);
	const plannedCookOptions = $derived<SearchComboboxOption[]>([
		{ value: '', label: m.plan_unassigned(), keywords: [m.plan_unassigned()] },
		...householdMembers.map((member) => ({
			value: member.userId,
			label: member.name,
			keywords: [member.name]
		}))
	]);

	const previewViewportGutter = 16;
	const previewTopOffset = $derived(
		Math.max(previewViewportGutter, (previewViewportHeight - heroHeight) / 2)
	);
	const previewLeadIn = $derived(Math.max(0, previewTopOffset - previewViewportGutter));
	const dateFormatter = new Intl.DateTimeFormat(getLocale(), {
		weekday: 'long',
		day: 'numeric',
		month: 'long'
	});

	const scheduleButtonClass =
		'flex min-h-11 w-full items-center gap-3 rounded-control bg-field px-4 py-2.5 text-left leading-snug font-medium tabular-nums transition-colors hover:bg-field-hover';

	const normalizeTimeToMinute = (time: string): string => {
		const match = /^(\d{2}):(\d{2})(?::\d{2})?$/.exec(time);
		return match ? `${match[1]}:${match[2]}` : time;
	};

	const minuteTimePattern = /^([01]\d|2[0-3]):[0-5]\d$/;

	const timeInputValue = (time: string): string => normalizeTimeToMinute(time);

	const timeTextFromInput = (time: string): string => {
		const digits = time.replace(/\D/g, '').slice(0, 4);
		if (digits.length <= 2) return digits;
		return `${digits.slice(0, 2)}:${digits.slice(2)}`;
	};

	const isMinuteTime = (time: string): boolean => minuteTimePattern.test(time);

	const minutesFromTime = (time: string): number | null => {
		const match = /^(\d{2}):(\d{2})(?::\d{2})?$/.exec(time);
		if (!match) return null;
		return Number(match[1]) * 60 + Number(match[2]);
	};

	const timeFromMinutes = (minutes: number): string => {
		const dayMinutes = 24 * 60;
		const wrappedMinutes = ((minutes % dayMinutes) + dayMinutes) % dayMinutes;
		const hours = Math.floor(wrappedMinutes / 60)
			.toString()
			.padStart(2, '0');
		const remainingMinutes = (wrappedMinutes % 60).toString().padStart(2, '0');
		return `${hours}:${remainingMinutes}`;
	};

	const timeOffset = (time: string, minutes: number): string => {
		const parsedTime = minutesFromTime(time);
		return parsedTime === null ? '' : timeFromMinutes(parsedTime + minutes);
	};

	const syncScheduledDateValue = (date: string) => {
		scheduledDateValue = date ? parseDate(date) : undefined;
	};

	const updateStartEating = (time: string) => {
		startEatingTime = timeTextFromInput(time);
		startCookingDraft = null;
	};

	const updateStartCooking = (time: string) => {
		const minuteTime = timeTextFromInput(time);
		if (!isMinuteTime(minuteTime)) {
			startCookingDraft = minuteTime;
			return;
		}
		startCookingDraft = null;
		startEatingTime = timeOffset(minuteTime, adjustedCookTimeMinutes);
	};

	const dateFromInput = (date: string): Date | null => {
		const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
		if (!match) return null;
		return new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
	};

	const scheduleSummary = $derived.by(() => {
		const date = dateFromInput(scheduledDate);
		if (!date) return onmealchange ? m.plan_choose_date() : m.plan_no_day_yet();

		const formattedDate = dateFormatter.format(date);
		if (!isMinuteTime(startCookingTime) || !isMinuteTime(startEatingTime)) return formattedDate;
		return `${formattedDate}, ${startCookingTime}–${startEatingTime}`;
	});
	const cookSummary = $derived(`${m.plan_cook()}: ${plannedCookName}`);

	const mealSignature = $derived(
		`${meal?.id ?? ''}|${meal?.date ?? ''}|${meal?.time ?? ''}|${meal?.title ?? ''}|${meal?.description ?? ''}|${meal?.cookTimeMinutes ?? ''}|${meal?.servingsPlanned ?? ''}|${meal?.plannedCookWorkosUserId ?? ''}`
	);

	const editedTime = $derived.by(() => {
		if (startEatingTime === '') return undefined;
		return isMinuteTime(startEatingTime) ? startEatingTime : meal?.time;
	});
	// Never stored: the cooking time can change while the meal is open, when a check-in syncs.
	const startCookingTime = $derived(
		startCookingDraft ?? (editedTime ? timeOffset(editedTime, -adjustedCookTimeMinutes) : '')
	);

	const mealDraft = (): Meal | null => {
		if (!meal) return null;
		const cookTime = Number(cookTimeDraft);
		return {
			...meal,
			date: scheduledDate || undefined,
			time: editedTime,
			title: customMeal ? titleDraft.trim() || m.plan_new_meal() : meal.title,
			description: customMeal ? descriptionDraft.trim() : meal.description,
			cookTimeMinutes:
				customMeal && cookTimeEdited
					? cookTimeDraft.trim() === ''
						? undefined
						: Number.isFinite(cookTime)
							? Math.max(0, Math.round(cookTime))
							: meal.cookTimeMinutes
					: meal.cookTimeMinutes,
			servingsPlanned: servings,
			plannedCookWorkosUserId: plannedCookDraft || undefined
		};
	};

	const saveMealDraft = async () => {
		const nextMeal = mealDraft();
		if (!nextMeal || saving) return;
		saving = true;
		saveError = null;
		try {
			await onmealchange?.(nextMeal);
			open = false;
		} catch (error) {
			saveError = errorText(error, m.notice_change_not_saved());
		} finally {
			saving = false;
		}
	};

	const openDeleteConfirm = () => {
		if (!meal || !onmealdelete || deleteConfirmOpen) return;
		deleteConfirmOpen = true;
	};

	/** The question stays open and shows the error when this rejects. */
	const deleteMeal = async () => {
		if (!meal) return;
		await onmealdelete?.(meal);
		deleteConfirmOpen = false;
		open = false;
	};

	const syncMealDraft = () => {
		const nextMealId = meal?.id ?? null;
		if (nextMealId !== lastMealId) scheduleEditorOpen = false;
		lastMealId = nextMealId;
		scheduledDate = meal?.date ?? '';
		syncScheduledDateValue(scheduledDate);
		startEatingTime = meal?.time ? normalizeTimeToMinute(meal.time) : '';
		startCookingDraft = null;
		titleDraft = meal?.title ?? '';
		descriptionDraft = meal?.description ?? '';
		cookTimeDraft = String(meal?.cookTimeMinutes ?? fallbackDurationMinutes);
		cookTimeEdited = false;
		servings = Math.max(1, Math.round(meal?.servingsPlanned ?? 1));
		plannedCookDraft = meal?.plannedCookWorkosUserId ?? '';
	};

	$effect(() => {
		const nextDate = scheduledDateValue?.toString() ?? '';
		if (nextDate && nextDate !== scheduledDate) scheduledDate = nextDate;
	});

	$effect(() => {
		if (open) return;
		deleteConfirmOpen = false;
		saveError = null;
	});

	$effect(() => {
		if (mealSignature === lastMealSignature) return;
		lastMealSignature = mealSignature;
		syncMealDraft();
	});

	$effect(() => {
		if (open && !wasOpen) syncMealDraft();
		if (!open && wasOpen) syncMealDraft();
		wasOpen = open;
	});

	$effect(() => {
		const element = heroElement;
		if (!open || !element) return;

		const updatePreviewMetrics = () => {
			previewViewportHeight = window.visualViewport?.height ?? window.innerHeight;
			heroHeight = element.offsetHeight;
		};
		const observer = new ResizeObserver(updatePreviewMetrics);
		observer.observe(element);
		updatePreviewMetrics();
		window.visualViewport?.addEventListener('resize', updatePreviewMetrics);
		window.addEventListener('resize', updatePreviewMetrics);

		return () => {
			observer.disconnect();
			window.visualViewport?.removeEventListener('resize', updatePreviewMetrics);
			window.removeEventListener('resize', updatePreviewMetrics);
		};
	});
</script>

{#snippet scheduleEditorControls()}
	<Calendar.Calendar
		type="single"
		bind:value={scheduledDateValue}
		weekStartsOn={weekStartsOn === 'sunday' ? 0 : 1}
		class="mx-auto p-0"
	/>
	<!-- Beside the calendar in the popover, so it fits under the button on a low screen. -->
	<div
		class="grid grid-cols-[repeat(auto-fit,minmax(min(8.5rem,100%),1fr))] gap-3 sm:w-44 sm:grid-cols-1 sm:gap-4"
	>
		<label class="grid content-end gap-1.5">
			<span class="text-sm font-semibold">{m.plan_start_cooking()}</span>
			<Input
				type="text"
				inputmode="numeric"
				autocomplete="off"
				maxlength={5}
				pattern="[0-9]{2}:[0-9]{2}"
				placeholder={m.plan_default_start_cooking_time()}
				value={timeInputValue(startCookingTime)}
				oninput={(event) => updateStartCooking(event.currentTarget.value)}
				class="tabular-nums"
			/>
		</label>
		<label class="grid gap-1.5">
			<span class="text-sm font-semibold">{m.plan_start_eating()}</span>
			<Input
				type="text"
				inputmode="numeric"
				autocomplete="off"
				maxlength={5}
				pattern="[0-9]{2}:[0-9]{2}"
				placeholder={m.plan_default_start_eating_time()}
				value={timeInputValue(startEatingTime)}
				oninput={(event) => updateStartEating(event.currentTarget.value)}
				class="tabular-nums"
			/>
		</label>
		<label class="col-span-full grid gap-1.5">
			<span class="text-sm font-semibold">{m.plan_cook()}</span>
			<SearchCombobox
				bind:value={plannedCookDraft}
				options={plannedCookOptions}
				placeholder={m.plan_unassigned()}
				searchPlaceholder={m.plan_search_cooks()}
				emptyText={m.plan_no_cooks_found()}
			/>
		</label>
	</div>
{/snippet}

{#snippet editFooter()}
	<div class="flex flex-wrap items-center justify-between gap-x-3 px-4 py-3 sm:px-6 sm:py-4">
		{#if saveError}
			<p role="alert" class="w-full pb-2 text-sm text-destructive">{saveError}</p>
		{/if}
		<Button.Root variant="ghost" class="-ml-3" onclick={openDeleteConfirm}
			>{m.plan_delete_meal()}</Button.Root
		>
		<Button.Root class="ml-auto" onclick={saveMealDraft}>{m.plan_save_meal()}</Button.Root>
	</div>
{/snippet}

<Dialog.Root bind:open>
	<Dialog.Portal>
		<Dialog.Overlay />
		<Dialog.AfterOverlay {open}>
			<DialogPrimitive.Content
				class="fixed inset-0 z-50 w-full overflow-hidden bg-transparent p-0 outline-none"
			>
				<div
					use:keyboardShortcut={{
						target: 'window',
						bindings: [
							{
								id: 'delete-open-meal',
								combo: { key: 'd' },
								handler: openDeleteConfirm,
								when: () => open && Boolean(meal && onmealdelete && !deleteConfirmOpen)
							}
						]
					}}
					class="contents"
				>
					{#if meal}
						<Sheet.Frame
							leadIn={previewLeadIn}
							closeLabel={m.plan_close_meal()}
							onclose={() => (open = false)}
							footer={onmealchange ? editFooter : undefined}
						>
							<!-- With large text on a phone, the words need the width beside the close button. -->
							<div class="sticky top-0 z-20 hidden h-19 bg-popover @max-[16rem]/sheet:block"></div>
							<div
								bind:this={heroElement}
								class="grid items-center gap-x-8 gap-y-6 px-4 pt-8 pb-8 @max-[16rem]/sheet:pt-0 sm:grid-cols-[13rem_minmax(0,1fr)] sm:px-6 sm:pt-7"
							>
								<MealPlate
									title={meal.title}
									image={meal.image}
									cookMinutes={adjustedCookTimeMinutes}
									class="w-52 max-w-full justify-self-center"
								/>

								<div class="grid min-w-0 content-center gap-4">
									<div class="grid justify-items-start gap-2 sm:pr-10">
										<Dialog.Title
											class="pr-0 text-[min(1.875rem,12vw)] break-words sm:text-[1.75rem]"
										>
											{meal.title}
										</Dialog.Title>
										{#if meal.familiarity}
											<Badge variant="secondary">{familiarityLabels[meal.familiarity]()}</Badge>
										{/if}
										<p class="text-base text-muted-foreground tabular-nums">
											{m.plan_cook_time_2()}
											<span class="font-semibold text-foreground"
												>{formatMinutes(cookTimeMinutes)}</span
											>{#if adjustedCookTimeMinutes !== cookTimeMinutes}<span class="mx-1.5">·</span
												>{m.plan_in_your_household()}
												<span class="font-semibold text-foreground"
													>{formatMinutes(adjustedCookTimeMinutes)}</span
												>{/if}
										</p>
									</div>
									{#if meal.description}
										<Dialog.Description class="text-base text-foreground">
											{meal.description}
										</Dialog.Description>
									{/if}
									{#if customMeal && onmealchange}
										<div class="flex flex-wrap items-end gap-3">
											<label class="grid min-w-0 flex-[1_1_9rem] gap-1.5 text-sm font-semibold">
												{m.plan_meal_name()}
												<Input type="text" bind:value={titleDraft} />
											</label>
											<label class="grid w-[8.5rem] max-w-full gap-1.5 text-sm font-semibold">
												{m.menu_cook_minutes()}
												<Input
													type="text"
													inputmode="numeric"
													bind:value={cookTimeDraft}
													oninput={() => (cookTimeEdited = true)}
													class="tabular-nums"
												/>
											</label>
										</div>
									{/if}

									{#snippet scheduled()}
										<CalendarDaysIcon class="size-5 shrink-0" />
										<span class="min-w-0">
											{scheduleSummary}
											{#if plannedCookDraft}
												<span class="block font-normal wrap-anywhere text-muted-foreground"
													>{cookSummary}</span
												>
											{/if}
										</span>
									{/snippet}
									<!-- A panel at the bottom of a phone, and a popover where there is room for one. -->
									{#if onmealchange && narrow.current}
										<Dialog.Root bind:open={scheduleEditorOpen}>
											<Dialog.Trigger class={scheduleButtonClass}>
												{@render scheduled()}
											</Dialog.Trigger>
											<Dialog.Portal>
												<Dialog.Overlay />
												<DialogPrimitive.Content
													class="fixed inset-x-0 bottom-0 z-50 grid max-h-[92svh] gap-4 overflow-y-auto rounded-t-surface bg-popover px-5 pt-5 pb-[calc(env(safe-area-inset-bottom)+1.25rem)] text-popover-foreground shadow-float outline-none"
												>
													<div class="flex items-center justify-between gap-3">
														<Dialog.Title class="pr-0 text-xl tracking-tight">
															{m.plan_schedule_meal()}
														</Dialog.Title>
														<Button.Root
															variant="secondary"
															onclick={() => (scheduleEditorOpen = false)}
														>
															{m.plan_done()}
														</Button.Root>
													</div>
													{@render scheduleEditorControls()}
												</DialogPrimitive.Content>
											</Dialog.Portal>
										</Dialog.Root>
									{:else if onmealchange}
										<Popover.Root bind:open={scheduleEditorOpen}>
											<Popover.Trigger class={scheduleButtonClass}>
												{@render scheduled()}
											</Popover.Trigger>
											<Popover.Content
												align="center"
												side="bottom"
												sideOffset={8}
												class="flex max-h-(--bits-popover-content-available-height) w-fit max-w-[calc(100vw-2rem)] flex-row items-start gap-6 overflow-y-auto p-5"
											>
												{@render scheduleEditorControls()}
											</Popover.Content>
										</Popover.Root>
									{:else}
										<p class="flex items-center gap-3 leading-snug font-medium tabular-nums">
											{@render scheduled()}
										</p>
									{/if}
								</div>
							</div>

							<div class="grid gap-9 px-4 pb-8 sm:px-6">
								<MealIngredients {ingredients} bind:servings />
								{#if instructions.length > 0}
									<section class="min-w-0">
										<h3 class="text-lg">{m.menu_instructions()}</h3>
										<ol class="mt-3 grid gap-4 text-base leading-relaxed">
											{#each instructions as instruction, index (`${index}:${instruction}`)}
												<li class="grid grid-cols-[2rem_minmax(0,1fr)]">
													<span class="font-display text-lg leading-[1.625rem] font-bold">
														{index + 1}
													</span>
													<span>{instruction}</span>
												</li>
											{/each}
										</ol>
									</section>
								{/if}
							</div>
						</Sheet.Frame>
					{/if}
				</div>
			</DialogPrimitive.Content>
		</Dialog.AfterOverlay>
	</Dialog.Portal>
</Dialog.Root>

<DeleteConfirmDialog
	bind:open={deleteConfirmOpen}
	title={m.plan_are_you_sure_you_want_to_delete()}
	description={customMeal ? undefined : m.plan_recipe_stays()}
	confirmLabel={m.plan_delete_meal()}
	cancelLabel={m.plan_keep_meal()}
	onconfirm={deleteMeal}
/>
