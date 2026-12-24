<script lang="ts">
	import MealCheckInDialog, {
		type MealCheckInPayload
	} from '$lib/components/dashboard/meal-check-in-dialog.svelte';
	import MealPlanCard from '$lib/components/dashboard/meal-plan-card.svelte';
	import { mealFeedbackVerdictLabels } from '$lib/components/dashboard/meal-labels';
	import type { Meal } from '$lib/components/dashboard/schedule-types';

	let open = $state(false);
	let meal = $state<Meal>({
		id: 'soup',
		title: 'Tomato soup',
		date: '2020-06-15',
		plannedCookWorkosUserId: 'cook',
		prepTimeMinutes: 10,
		cookTimeMinutes: 20
	});
	function save({ cooked, cookTime, verdict, reason }: MealCheckInPayload) {
		meal = {
			...meal,
			status: cooked ? 'cooked' : 'skipped',
			latestCheckIn: { cookTime, verdict, reason }
		};
	}
</script>

<div class="review">
	<MealPlanCard {meal} showImage imageLayout="side-compact" oncheckin={() => (open = true)} />
	<p aria-live="polite">
		{#if meal.latestCheckIn}
			{meal.status === 'skipped'
				? 'Skipped'
				: meal.latestCheckIn.cookTime
					? `Cooked in ${meal.latestCheckIn.cookTime} min`
					: 'Cooked'} · {mealFeedbackVerdictLabels[meal.latestCheckIn.verdict]}
		{/if}
	</p>
</div>
<MealCheckInDialog {meal} currentUserId="cook" bind:open onsubmit={save} />

<style>
	.review {
		width: min(23rem, 94%);
		position: relative;
		transform: rotate(-4deg);
		border-radius: 1rem;
		box-shadow: 0 0 0 0.45rem var(--background);
	}
	p {
		position: absolute;
		width: 120%;
		left: -10%;
		text-align: center;
		transform: rotate(4deg);
		top: calc(100% + 1.4rem);
		font: 800 1rem var(--planner-font);
	}
	.review :global(.tile) {
		padding: 1.3rem;
		display: grid;
		grid-template-columns: 30% 1fr;
		gap: 0.75rem;
	}
	.review :global(.art) {
		width: 100%;
		grid-row: span 2;
	}
	.review :global(.check) {
		justify-self: start;
		font-size: 1rem;
		min-height: 2.75rem;
		padding-inline: 1rem;
	}
	.review :global(.title) {
		font-size: 1.2rem;
	}
	@media (width < 26rem) {
		.review :global(.tile) {
			padding: 0.9rem;
			gap: 0.5rem;
		}
	}
</style>
