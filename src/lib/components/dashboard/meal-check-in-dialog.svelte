<script lang="ts">
	import * as m from '$lib/paraglide/messages';
	import * as Dialog from '$lib/components/ui/dialog';
	import MealCheckInForm from './meal-check-in-form.svelte';
	import type { Meal, MealCheckInPayload } from './schedule-types';

	let {
		open = $bindable(false),
		meal,
		currentUserId,
		onsubmit
	}: {
		open?: boolean;
		meal: Meal | null;
		currentUserId?: string;
		onsubmit?: (payload: MealCheckInPayload) => void | Promise<void>;
	} = $props();
</script>

<Dialog.Root bind:open>
	<Dialog.Content
		class="max-h-[calc(100svh-2rem)] overflow-y-auto rounded-3xl p-6 sm:max-w-[26rem]"
	>
		<Dialog.Header>
			<Dialog.Title class="text-xl">{m.plan_meal_check_in()}</Dialog.Title>
			<Dialog.Description class="text-sm">
				{meal ? `How did ${meal.title} go?` : 'Record how this meal went.'}
			</Dialog.Description>
		</Dialog.Header>
		{#if meal}
			{#key meal.id}
				<MealCheckInForm
					{meal}
					canReportCookTime={Boolean(
						meal.plannedCookWorkosUserId && currentUserId === meal.plannedCookWorkosUserId
					)}
					{onsubmit}
					ondone={() => (open = false)}
				>
					{#snippet actions({ busy })}
						<button
							type="button"
							disabled={busy}
							class="h-11 rounded-full px-5 text-sm font-semibold hover:bg-muted"
							onclick={() => (open = false)}
						>
							{m.settings_cancel()}
						</button>
					{/snippet}
				</MealCheckInForm>
			{/key}
		{/if}
	</Dialog.Content>
</Dialog.Root>
