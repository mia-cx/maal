<script lang="ts">
	import * as m from '$lib/paraglide/messages';
	import { Button } from '$lib/components/ui/button';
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
	<Dialog.Content class="sm:max-w-[26rem]">
		{#if meal}
			<Dialog.Header>
				<Dialog.Title>{m.plan_meal_check_in()}</Dialog.Title>
				<Dialog.Description>{meal.title}</Dialog.Description>
			</Dialog.Header>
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
						<Button variant="ghost" disabled={busy} onclick={() => (open = false)}>
							{m.settings_cancel()}
						</Button>
					{/snippet}
				</MealCheckInForm>
			{/key}
		{/if}
	</Dialog.Content>
</Dialog.Root>
