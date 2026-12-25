<script lang="ts">
	import * as m from '$lib/paraglide/messages';
	import * as Button from '$lib/components/ui/button';
	import * as Calendar from '$lib/components/ui/calendar';
	import * as Dialog from '$lib/components/ui/dialog';
	import * as Sheet from '$lib/components/ui/sheet';
	import DeleteConfirmDialog from '$lib/components/delete-confirm-dialog.svelte';
	import { keyboardShortcut } from '$lib/actions/keyboard-shortcut';
	import { Input } from '$lib/components/ui/input';
	import * as Popover from '$lib/components/ui/popover';
	import { Separator } from '$lib/components/ui/separator';
	import SearchCombobox, {
		type SearchComboboxOption
	} from '$lib/components/ui/search-combobox.svelte';
	import { parseDate, type DateValue } from '@internationalized/date';
	import { Dialog as DialogPrimitive } from 'bits-ui';
	import { displayIngredients } from '$lib/recipes/ingredient-display';
	import { convertInstructionTemperatures } from '$lib/recipes/instruction-temperatures';
	import { emptyTaxonomyPreferences, type MeasurePreferences } from '$lib/taxonomy/preferences';
	import { familiarityLabels } from './meal-labels';
	import type { HouseholdMember, Meal, MealFamiliarity } from './schedule-types';

	const fallbackDurationMinutes = 30;

	const familiarityTone: Record<MealFamiliarity, string> = {
		exploration: 'border-meal-load-medium/40 bg-meal-load-medium/10 text-foreground',
		safe: 'border-meal-load-low/40 bg-meal-load-low/10 text-foreground',
		wildcard: 'border-meal-load-high/40 bg-meal-load-high/10 text-foreground'
	};

	let {
		meal,
		open = $bindable(false),
		householdMembers = [],
		onmealchange,
		onmealdelete,
		unitPreferences = emptyTaxonomyPreferences()
	}: {
		meal: Meal | null;
		open?: boolean;
		householdMembers?: HouseholdMember[];
		onmealchange?: (meal: Meal) => void;
		onmealdelete?: (meal: Meal) => void;
		unitPreferences?: MeasurePreferences;
	} = $props();

	let lastMealId = $state<string | null>(null);
	let lastMealSignature = $state('');
	let wasOpen = $state(false);
	let scheduledDate = $state('');
	let scheduledDateValue = $state<DateValue | undefined>();
	let startCookingTime = $state('');
	let startEatingTime = $state('');
	let titleDraft = $state('');
	let descriptionDraft = $state('');
	let cookTimeDraft = $state('30');
	let cookTimeEdited = $state(false);
	let servingsDraft = $state('1');
	let plannedCookDraft = $state('');
	let scheduleEditorOpen = $state(false);
	let deleteConfirmOpen = $state(false);
	let heroElement = $state<HTMLElement>();
	let previewViewportHeight = $state(0);
	let heroHeight = $state(0);

	const numericServings = (value: string): number => {
		const servings = Number(value);
		return Number.isFinite(servings) ? Math.max(1, Math.round(servings)) : 1;
	};

	const customMeal = $derived(Boolean(meal && !meal.userRecipeId));
	const recipeServings = $derived(meal?.baseServings ?? meal?.servingsPlanned ?? 1);
	const ingredients = $derived(
		displayIngredients(meal?.ingredients ?? [], {
			preferences: unitPreferences,
			language: meal?.recipeLanguage ?? null,
			scale: recipeServings > 0 ? numericServings(servingsDraft) / recipeServings : 1
		})
	);
	const instructions = $derived(
		(meal?.instructions ?? []).map((instruction) =>
			convertInstructionTemperatures(instruction, unitPreferences)
		)
	);
	const cookTimeMinutes = $derived(meal?.cookTimeMinutes ?? fallbackDurationMinutes);
	const adjustedCookTimeMinutes = $derived(meal?.adjustedCookTimeMinutes ?? cookTimeMinutes);
	const familiarityLabel = $derived(
		meal?.familiarity ? familiarityLabels[meal.familiarity] : 'Option'
	);
	const familiarityClass = $derived(
		meal?.familiarity
			? familiarityTone[meal.familiarity]
			: 'border-border bg-muted/40 text-foreground'
	);
	const plannedCookName = $derived(
		householdMembers.find((member) => member.userId === plannedCookDraft)?.name ??
			(plannedCookDraft ? 'Unknown cook' : 'Unassigned')
	);
	const plannedCookOptions = $derived<SearchComboboxOption[]>([
		{ value: '', label: 'Unassigned', keywords: ['none', 'unassigned'] },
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
	const dateFormatter = new Intl.DateTimeFormat('en-GB', {
		weekday: 'short',
		day: 'numeric',
		month: 'short',
		year: 'numeric'
	});

	const formatDuration = (minutes: number): string => {
		if (minutes < 60) return `${minutes} min`;
		const hours = Math.floor(minutes / 60);
		const remainder = minutes % 60;
		return remainder ? `${hours} hr ${remainder} min` : `${hours} hr`;
	};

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
		const minuteTime = timeTextFromInput(time);
		startEatingTime = minuteTime;
		if (isMinuteTime(minuteTime))
			startCookingTime = timeOffset(minuteTime, -adjustedCookTimeMinutes);
	};

	const updateStartCooking = (time: string) => {
		const minuteTime = timeTextFromInput(time);
		startCookingTime = minuteTime;
		if (isMinuteTime(minuteTime)) startEatingTime = timeOffset(minuteTime, adjustedCookTimeMinutes);
	};

	const dateFromInput = (date: string): Date | null => {
		const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
		if (!match) return null;
		return new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
	};

	const scheduleSummary = $derived.by(() => {
		const date = dateFromInput(scheduledDate);
		if (!date) return 'Choose a date and time';

		const formattedDate = dateFormatter.format(date);
		if (!isMinuteTime(startCookingTime) || !isMinuteTime(startEatingTime)) return formattedDate;
		return `${formattedDate}, ${startCookingTime}-${startEatingTime}`;
	});
	const cookSummary = $derived(`Cook: ${plannedCookName}`);

	const mealSignature = $derived(
		`${meal?.id ?? ''}|${meal?.date ?? ''}|${meal?.time ?? ''}|${meal?.title ?? ''}|${meal?.description ?? ''}|${meal?.cookTimeMinutes ?? ''}|${meal?.servingsPlanned ?? ''}|${meal?.plannedCookWorkosUserId ?? ''}`
	);

	const editedTime = $derived.by(() => {
		if (startEatingTime === '') return undefined;
		return isMinuteTime(startEatingTime) ? startEatingTime : meal?.time;
	});

	const normalizedServings = (): number | undefined => {
		const servings = Number(servingsDraft);
		if (!Number.isFinite(servings)) return meal?.servingsPlanned;
		return Math.max(1, Math.round(servings));
	};

	const updateServingsDraft = (value: string) => {
		servingsDraft = value;
	};

	const mealDraft = (): Meal | null => {
		if (!meal) return null;
		const cookTime = Number(cookTimeDraft);
		return {
			...meal,
			date: scheduledDate || undefined,
			time: editedTime,
			title: customMeal ? titleDraft.trim() || 'New meal' : meal.title,
			description: customMeal ? descriptionDraft.trim() : meal.description,
			cookTimeMinutes:
				customMeal && cookTimeEdited
					? cookTimeDraft.trim() === ''
						? undefined
						: Number.isFinite(cookTime)
							? Math.max(0, Math.round(cookTime))
							: meal.cookTimeMinutes
					: meal.cookTimeMinutes,
			servingsPlanned: normalizedServings(),
			plannedCookWorkosUserId: plannedCookDraft || undefined
		};
	};

	const saveMealDraft = () => {
		const nextMeal = mealDraft();
		if (!nextMeal) return;
		onmealchange?.(nextMeal);
		open = false;
	};

	const openDeleteConfirm = () => {
		if (!meal || !onmealdelete || deleteConfirmOpen) return;
		deleteConfirmOpen = true;
	};

	const deleteMeal = () => {
		if (!meal) return;
		onmealdelete?.(meal);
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
		startCookingTime = meal?.time ? timeOffset(meal.time, -adjustedCookTimeMinutes) : '';
		titleDraft = meal?.title ?? '';
		descriptionDraft = meal?.description ?? '';
		cookTimeDraft = String(meal?.cookTimeMinutes ?? fallbackDurationMinutes);
		cookTimeEdited = false;
		servingsDraft = String(Math.max(1, Math.round(meal?.servingsPlanned ?? 1)));
		plannedCookDraft = meal?.plannedCookWorkosUserId ?? '';
	};

	$effect(() => {
		const nextDate = scheduledDateValue?.toString() ?? '';
		if (nextDate && nextDate !== scheduledDate) scheduledDate = nextDate;
	});

	$effect(() => {
		if (!open) deleteConfirmOpen = false;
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
	<Calendar.Calendar type="single" bind:value={scheduledDateValue} class="mx-auto p-0" />
	<Separator class="my-2" />
	<div class="grid gap-2 sm:grid-cols-2">
		<label class="grid gap-1">
			<span class="text-xs font-medium text-muted-foreground">{m.plan_start_cooking()}</span>
			<Input
				type="text"
				inputmode="numeric"
				autocomplete="off"
				maxlength={5}
				pattern="[0-9]{2}:[0-9]{2}"
				placeholder={m.plan_default_start_cooking_time()}
				value={timeInputValue(startCookingTime)}
				oninput={(event) => updateStartCooking(event.currentTarget.value)}
				class="h-9 px-3 tabular-nums"
			/>
		</label>
		<label class="grid gap-1">
			<span class="text-xs font-medium text-muted-foreground">{m.plan_start_eating()}</span>
			<Input
				type="text"
				inputmode="numeric"
				autocomplete="off"
				maxlength={5}
				pattern="[0-9]{2}:[0-9]{2}"
				placeholder={m.plan_default_start_eating_time()}
				value={timeInputValue(startEatingTime)}
				oninput={(event) => updateStartEating(event.currentTarget.value)}
				class="h-9 px-3 tabular-nums"
			/>
		</label>
		<label class="grid gap-1 sm:col-span-2">
			<span class="text-xs font-medium text-muted-foreground">{m.plan_cook()}</span>
			<SearchCombobox
				bind:value={plannedCookDraft}
				options={plannedCookOptions}
				placeholder={m.plan_unassigned()}
				searchPlaceholder={m.plan_search_cooks()}
				emptyText={m.plan_no_cooks_found()}
				class="h-9 px-3 text-sm md:text-xs/relaxed"
			/>
		</label>
	</div>
{/snippet}

<Dialog.Root bind:open>
	<Dialog.Portal>
		<Dialog.Overlay />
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
						closeLabel="Close meal preview"
						onclose={() => (open = false)}
					>
						<div bind:this={heroElement} class="relative overflow-hidden rounded-t-xl">
							{#if meal.image}
								<img src={meal.image} alt={meal.title} class="aspect-[2/1] w-full object-cover" />
							{/if}

							<section class="px-5 py-5">
								<Dialog.Header class="pr-8 sm:pr-10">
									<div class="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2">
										<Dialog.Title
											class="min-w-0 text-4xl leading-tight font-semibold tracking-tight sm:text-2xl"
										>
											{meal.title}
										</Dialog.Title>
										<div
											class={`inline-flex w-fit shrink-0 items-center rounded-sm border px-2 py-1 text-xs leading-none font-semibold ${familiarityClass}`}
										>
											{familiarityLabel}
										</div>
									</div>
									{#if customMeal}
										<div class="mt-3 grid gap-2 sm:grid-cols-[minmax(0,1fr)_8rem]">
											<label class="grid gap-1">
												<span class="text-xs font-medium text-muted-foreground"
													>{m.plan_meal_name()}</span
												>
												<Input type="text" bind:value={titleDraft} class="h-9 px-3" />
											</label>
											<label class="grid gap-1">
												<span class="text-xs font-medium text-muted-foreground"
													>{m.menu_cook_minutes()}</span
												>
												<Input
													type="text"
													inputmode="numeric"
													bind:value={cookTimeDraft}
													oninput={() => (cookTimeEdited = true)}
													class="h-9 px-3 tabular-nums"
												/>
											</label>
										</div>
									{/if}
								</Dialog.Header>

								<div class="mt-3 space-y-4">
									{#if meal.description}
										<Dialog.Description class="text-sm leading-relaxed text-foreground">
											{meal.description}
										</Dialog.Description>
									{/if}

									<div class="space-y-2 text-sm leading-relaxed">
										<p>
											<span class="font-medium">{m.plan_cook_time()}</span>
											<span class="tabular-nums">{formatDuration(cookTimeMinutes)}</span>
											<span class="mx-1 text-muted-foreground">•</span>
											<span class="font-medium">{m.plan_adjusted()}</span>
											<span class="tabular-nums">{formatDuration(adjustedCookTimeMinutes)}</span>
										</p>

										<div>
											<button
												type="button"
												aria-expanded={scheduleEditorOpen}
												class="w-full rounded-md border border-border bg-muted/20 px-3 py-2 text-left text-sm font-medium tabular-nums hover:bg-muted/40 focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none sm:hidden"
												onclick={() => (scheduleEditorOpen = true)}
											>
												{scheduleSummary} · {cookSummary}
											</button>

											<Popover.Root bind:open={scheduleEditorOpen}>
												<Popover.Trigger
													class="hidden w-full rounded-md border border-border bg-muted/20 px-3 py-2 text-left text-sm font-medium tabular-nums hover:bg-muted/40 focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none sm:block"
												>
													{scheduleSummary} · {cookSummary}
												</Popover.Trigger>
												<Popover.Content
													align="center"
													side="bottom"
													sideOffset={8}
													class="hidden w-fit max-w-[calc(100vw-2rem)] border border-border sm:flex"
												>
													{@render scheduleEditorControls()}
												</Popover.Content>
											</Popover.Root>
										</div>
									</div>
								</div>
							</section>
						</div>

						<div class="space-y-4 px-5 pb-5">
							<Separator />

							<section class="min-w-0">
								<div class="flex items-center justify-between gap-3">
									<h3 class="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
										{m.menu_ingredients()}
									</h3>
									<label class="flex items-center gap-2 text-xs font-medium text-muted-foreground">
										{m.plan_serves()}
										<Input
											type="number"
											min="1"
											step="1"
											value={servingsDraft}
											oninput={(event) => updateServingsDraft(event.currentTarget.value)}
											class="h-7 w-20 px-2 text-right tabular-nums"
										/>
									</label>
								</div>
								{#if ingredients.length > 0}
									<ul class="mt-3 space-y-2 text-sm leading-snug">
										{#each ingredients as ingredient, index (`${index}:${ingredient}`)}
											<li class="flex gap-2">
												<span class="mt-1.5 size-1.5 shrink-0 rounded-full bg-meal-load-medium"
												></span>
												<span>{ingredient}</span>
											</li>
										{/each}
									</ul>
								{:else}
									<p class="mt-3 text-sm text-muted-foreground">
										{m.plan_ingredients_are_not_saved_yet()}
									</p>
								{/if}
							</section>

							<section class="min-w-0">
								<h3 class="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
									{m.menu_instructions()}
								</h3>
								{#if instructions.length > 0}
									<ol class="mt-3 space-y-3 text-sm leading-relaxed">
										{#each instructions as instruction, index (`${index}:${instruction}`)}
											<li class="grid grid-cols-[1.5rem_minmax(0,1fr)] gap-2">
												<span
													class="flex size-6 items-center justify-center rounded-sm bg-muted text-xs font-medium text-muted-foreground tabular-nums"
												>
													{index + 1}
												</span>
												<span>{instruction}</span>
											</li>
										{/each}
									</ol>
								{:else}
									<p class="mt-3 text-sm text-muted-foreground">
										{m.plan_instructions_are_not_saved_yet()}
									</p>
								{/if}
							</section>
						</div>

						{#snippet footer()}
							<div
								class="flex items-center justify-between gap-3 rounded-b-xl border-t border-border bg-popover/95 px-5 py-3 shadow-[0_-12px_24px_-18px_rgba(0,0,0,0.45)] backdrop-blur"
							>
								<Button.Root variant="destructive" onclick={openDeleteConfirm}
									>{m.plan_delete()}</Button.Root
								>
								<Button.Root onclick={saveMealDraft}>{m.plan_save_meal()}</Button.Root>
							</div>
						{/snippet}
					</Sheet.Frame>
					{#if scheduleEditorOpen}
						<button
							type="button"
							aria-label={m.plan_close_schedule_editor()}
							class="pointer-events-auto fixed inset-0 z-[70] bg-background/55 backdrop-blur-[1px] sm:hidden"
							onclick={() => (scheduleEditorOpen = false)}
						></button>
						<section
							aria-label={m.plan_edit_schedule()}
							class="pointer-events-auto fixed inset-x-0 bottom-0 z-[80] max-h-[82svh] overflow-y-auto rounded-t-xl border border-border bg-popover px-4 pt-3 pb-[calc(env(safe-area-inset-bottom)+1rem)] text-popover-foreground shadow-2xl ring-1 ring-foreground/10 sm:hidden"
						>
							<div class="mx-auto mb-3 h-1.5 w-16 rounded-full bg-muted-foreground/25"></div>
							<div class="mb-3 flex items-center justify-between gap-3">
								<div class="min-w-0">
									<h3 class="text-sm font-semibold">{m.plan_schedule_meal()}</h3>
									<p class="truncate text-xs text-muted-foreground">
										{scheduleSummary} · {cookSummary}
									</p>
								</div>
								<button
									type="button"
									class="rounded-md border border-border px-3 py-1.5 text-xs font-medium hover:bg-muted"
									onclick={() => (scheduleEditorOpen = false)}
								>
									{m.plan_done()}
								</button>
							</div>
							{@render scheduleEditorControls()}
						</section>
					{/if}
				{/if}
			</div>
		</DialogPrimitive.Content>
	</Dialog.Portal>
</Dialog.Root>

<DeleteConfirmDialog
	bind:open={deleteConfirmOpen}
	title={m.plan_are_you_sure_you_want_to_delete()}
	description="This removes the meal from your plan. It does not delete the recipe from My Menu."
	confirmLabel="Delete meal"
	cancelLabel="Keep meal"
	onconfirm={deleteMeal}
/>
