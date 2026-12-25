<script lang="ts">
	import * as m from '$lib/paraglide/messages';
	import { Input } from '$lib/components/ui/input';
	import { Textarea } from '$lib/components/ui/textarea';
	import { untrack, type Snippet } from 'svelte';
	import { mealFeedbackVerdictLabels } from './meal-labels';
	import MealPlate from './meal-plate.svelte';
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
	let cookTime = $state(String(initial.latestCheckIn?.cookTime ?? initial.cookTimeMinutes ?? ''));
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
			error = submitError instanceof Error ? submitError.message : 'Could not save check-in.';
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
			'min-h-11 rounded-2xl px-2 py-1.5 text-sm leading-tight font-semibold transition-colors',
			selected
				? 'bg-foreground text-background'
				: 'bg-muted text-muted-foreground hover:text-foreground'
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
		class="mx-auto w-36"
	/>

	<div class="grid gap-1.5">
		<p class="text-sm font-semibold">{m.plan_was_this_meal_cooked_and_eaten()}</p>
		<div class="grid grid-cols-2 gap-1.5">
			{@render choice(m.plan_cooked_eaten(), cooked, () => (cooked = true))}
			{@render choice(m.plan_skipped(), !cooked, () => (cooked = false))}
		</div>
	</div>

	<div class="grid gap-1.5">
		<p class="text-sm font-semibold">{m.plan_verdict()}</p>
		<div class="grid grid-cols-3 gap-1.5">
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
				placeholder={m.plan_default_cook_minutes()}
				disabled={!cooked}
				class="h-11 rounded-xl px-3 text-base tabular-nums md:text-base"
			/>
		</label>
	{/if}

	<label class="grid gap-1.5 text-sm font-semibold">
		{m.plan_notes()}
		<Textarea
			bind:value={reason}
			placeholder={m.plan_what_worked_or_didn_t()}
			class="rounded-xl px-3 py-2 text-base md:text-base"
		/>
	</label>

	{#if error}<p role="alert" class="text-sm text-destructive">{error}</p>{/if}

	<div class="flex justify-end gap-2">
		{@render actions?.({ busy })}
		<button
			type="submit"
			disabled={busy}
			class="h-11 rounded-full bg-[var(--brand-salmon)] px-6 text-sm font-semibold text-white transition-opacity hover:opacity-90 disabled:opacity-50"
		>
			{busy ? m.plan_saving() : m.plan_save_check_in()}
		</button>
	</div>
</form>
