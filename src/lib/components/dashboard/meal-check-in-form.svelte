<script lang="ts">
	import * as m from '$lib/paraglide/messages';
	import { errorText } from '$lib/readable-error';
	import { intoView } from '$lib/components/into-view.js';
	import { Button } from '$lib/components/ui/button';
	import { Input } from '$lib/components/ui/input';
	import { Textarea } from '$lib/components/ui/textarea';
	import { untrack, type Snippet } from 'svelte';
	import { mealFeedbackVerdictLabels } from './meal-labels';
	import MealPlate from './meal-plate.svelte';
	import { cookMinutes } from './meal-time';
	import type { MealFeedbackVerdict } from '$lib/domain/meal-feedback';
	import type { Meal, MealCheckInPayload } from './schedule-types';

	/** How a meal went. The plate shows each answer straight away. */
	let {
		meal,
		canReportCookTime = false,
		onsubmit,
		ondone,
		actions
	}: {
		meal: Meal;
		canReportCookTime?: boolean;
		onsubmit?: (payload: MealCheckInPayload) => void | Promise<void>;
		ondone?: () => void;
		/** Extra buttons beside the save button. */
		actions?: Snippet<[{ busy: boolean }]>;
	} = $props();

	const verdicts: MealFeedbackVerdict[] = ['repeat', 'neutral', 'avoid'];
	const initial = untrack(() => meal);

	let cooked = $state(initial.latestCheckIn ? initial.status === 'cooked' : true);
	let verdict = $state<MealFeedbackVerdict>(initial.latestCheckIn?.verdict ?? 'repeat');
	// Starts at the time the plan showed. With the recipe's time instead, saving without a look would
	// pull the household's own time back to it.
	let cookTime = $state(String(initial.latestCheckIn?.cookTime ?? (cookMinutes(initial) || '')));
	let reason = $state(initial.latestCheckIn?.reason ?? '');
	let busy = $state(false);
	let error = $state<string | null>(null);

	const parsedCookTime = (): number | undefined => {
		const value = Number(cookTime.trim());
		return Number.isFinite(value) && value > 0 ? Math.round(value) : undefined;
	};

	const submit = async (event: SubmitEvent) => {
		event.preventDefault();
		if (!onsubmit) return;
		busy = true;
		error = null;
		try {
			await onsubmit({
				meal,
				cooked,
				verdict,
				cookTime: cooked && canReportCookTime ? parsedCookTime() : undefined,
				reason: reason.trim() || undefined
			});
			ondone?.();
		} catch (submitError) {
			error = errorText(submitError, m.plan_check_in_failed());
		} finally {
			busy = false;
		}
	};
</script>

{#snippet choice(label: string, selected: boolean, choose: () => void)}
	<button
		type="button"
		aria-pressed={selected}
		class={[
			'min-h-11 rounded-control px-2 py-1.5 text-[0.9375rem] leading-tight font-semibold transition-colors',
			selected ? 'bg-foreground text-background' : 'bg-field hover:bg-field-hover'
		]}
		onclick={choose}
	>
		{label}
	</button>
{/snippet}

<form class="grid gap-4" onsubmit={submit}>
	<MealPlate
		title={meal.title}
		image={meal.image}
		state={cooked ? 'eaten' : 'skipped'}
		{verdict}
		class="mx-auto w-36 max-w-full"
	/>

	<div class="grid gap-1.5">
		<p class="text-sm font-semibold">{m.plan_was_this_meal_cooked_and_eaten()}</p>
		<div class="grid grid-cols-[repeat(auto-fit,minmax(min(7rem,100%),1fr))] gap-1.5">
			{@render choice(m.plan_cooked_eaten(), cooked, () => (cooked = true))}
			{@render choice(m.plan_skipped(), !cooked, () => (cooked = false))}
		</div>
	</div>

	<div class="grid gap-1.5">
		<p class="text-sm font-semibold">{m.plan_verdict()}</p>
		<div class="grid grid-cols-[repeat(auto-fit,minmax(min(5rem,100%),1fr))] gap-1.5">
			{#each verdicts as option (option)}
				{@render choice(
					mealFeedbackVerdictLabels[option](),
					verdict === option,
					() => (verdict = option)
				)}
			{/each}
		</div>
	</div>

	{#if canReportCookTime}
		<label class="grid gap-1.5 text-sm font-semibold">
			{m.plan_how_long_did_it_take_to_cook_this_meal()}
			<Input
				bind:value={cookTime}
				type="text"
				inputmode="numeric"
				disabled={!cooked}
				class="tabular-nums"
			/>
		</label>
	{/if}

	<label class="grid gap-1.5 text-sm font-semibold">
		{m.plan_notes()}
		<Textarea bind:value={reason} class="min-h-16" />
	</label>

	{#if error}
		<p role="alert" class="text-sm text-destructive" {@attach intoView}>{error}</p>
	{/if}

	<div class="flex flex-wrap justify-end gap-2">
		{@render actions?.({ busy })}
		<Button type="submit" disabled={busy}>
			{busy ? m.plan_saving() : m.plan_save_check_in()}
		</Button>
	</div>
</form>
