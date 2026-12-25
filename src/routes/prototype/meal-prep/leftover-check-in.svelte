<script lang="ts">
	import MealPlate from '$lib/components/dashboard/meal-plate.svelte';
	import type { Meal } from '$lib/components/dashboard/schedule-types';
	import * as Dialog from '$lib/components/ui/dialog';
	import type { LeftoverOutcome } from './batches';
	import Stepper from './stepper.svelte';

	/** One tap: nothing about cooking, because nobody cooked. */
	let {
		open = $bindable(false),
		meal,
		max,
		onsubmit
	}: {
		open?: boolean;
		meal: Meal | null;
		max: number;
		onsubmit: (outcome: LeftoverOutcome, portions: number) => void;
	} = $props();

	let portions = $state(1);
	$effect(() => {
		if (open) portions = meal?.servingsPlanned ?? 1;
	});
	const answer = (outcome: LeftoverOutcome) => {
		onsubmit(outcome, portions);
		open = false;
	};
</script>

<Dialog.Root bind:open>
	<Dialog.Content class="rounded-3xl p-6 sm:max-w-[24rem]">
		{#if meal}
			<Dialog.Header>
				<Dialog.Title class="text-xl">{meal.title}, ready to eat</Dialog.Title>
				<Dialog.Description class="text-sm">What happened to it?</Dialog.Description>
			</Dialog.Header>
			<MealPlate title={meal.title} image={meal.image} vessel="box" class="mx-auto w-32" />
			<div class="flex items-center justify-between">
				<span class="text-sm font-semibold">Portions</span>
				<Stepper
					value={portions}
					min={1}
					{max}
					label="portions"
					onchange={(value) => (portions = value)}
				/>
			</div>
			<div class="grid gap-2">
				<button
					type="button"
					class="h-12 rounded-full bg-[var(--brand-salmon)] font-semibold text-white hover:opacity-90"
					onclick={() => answer('eaten')}>Eaten</button
				>
				<button
					type="button"
					class="h-12 rounded-full bg-muted font-semibold hover:bg-accent"
					onclick={() => answer('kept')}>Keep it for later</button
				>
				<button
					type="button"
					class="h-12 rounded-full font-semibold text-muted-foreground hover:bg-muted"
					onclick={() => answer('thrown')}>Thrown away</button
				>
			</div>
		{/if}
	</Dialog.Content>
</Dialog.Root>
