<script lang="ts">
	import MealCheckInForm from '$lib/components/dashboard/meal-check-in-form.svelte';
	import type { Meal, MealCheckInPayload } from '$lib/components/dashboard/schedule-types';
	import * as Dialog from '$lib/components/ui/dialog';
	import { madeBy } from './batches';
	import Stepper from './stepper.svelte';

	/** The normal check-in, and for a batch also how much there is now. */
	let {
		open = $bindable(false),
		meal,
		onsubmit
	}: {
		open?: boolean;
		meal: Meal | null;
		onsubmit: (payload: MealCheckInPayload, made: number, eaten: number) => void;
	} = $props();

	let made = $state(1);
	let eaten = $state(0);
	$effect(() => {
		if (!open || !meal) return;
		made = madeBy(meal);
		eaten = meal.servingsPlanned ?? 0;
	});
</script>

<Dialog.Root bind:open>
	<Dialog.Content
		class="max-h-[calc(100svh-1.5rem)] overflow-y-auto rounded-3xl p-6 sm:max-w-[26rem]"
	>
		{#if meal}
			<Dialog.Header>
				<Dialog.Title class="text-xl">How did {meal.title} go?</Dialog.Title>
			</Dialog.Header>
			{#if meal.batch}
				<div class="grid gap-1">
					<div class="flex items-center justify-between">
						<span class="text-sm font-semibold">Portions it made</span>
						<Stepper
							value={made}
							min={1}
							label="portions it made"
							onchange={(value) => {
								made = value;
								eaten = Math.min(eaten, value);
							}}
						/>
					</div>
					<div class="flex items-center justify-between">
						<span class="text-sm font-semibold">Eaten that day</span>
						<Stepper
							value={eaten}
							max={made}
							label="portions eaten that day"
							onchange={(value) => (eaten = value)}
						/>
					</div>
				</div>
			{/if}
			{#key meal.id}
				<MealCheckInForm
					{meal}
					canReportCookTime
					onsubmit={(payload) => onsubmit(payload, made, eaten)}
					ondone={() => (open = false)}
				/>
			{/key}
		{/if}
	</Dialog.Content>
</Dialog.Root>
