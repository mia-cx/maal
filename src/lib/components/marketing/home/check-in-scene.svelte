<script lang="ts">
	import MealCheckInForm from '$lib/components/dashboard/meal-check-in-form.svelte';
	import type { MealCheckInPayload } from '$lib/components/dashboard/schedule-types.js';
	import { checkInMeal } from './sample-week';

	const recipeMinutes = checkInMeal.cookTimeMinutes ?? 0;
	let saved = $state<MealCheckInPayload | null>(null);
	const outcome = $derived(
		!saved
			? ''
			: !saved.cooked
				? 'Marked as skipped'
				: saved.cookTime && saved.cookTime !== recipeMinutes
					? `Tomato pasta takes you ${saved.cookTime} minutes`
					: 'Check-in saved'
	);
</script>

<section class="check-in">
	<div class="copy">
		<h2>How did it go?</h2>
		<p>My Menu then shows how long each recipe takes in your household.</p>
	</div>
	<p class="outcome" role="status">{outcome}</p>
	<div class="form">
		<MealCheckInForm
			meal={checkInMeal}
			canReportCookTime
			onsubmit={(payload) => void (saved = payload)}
		/>
	</div>
</section>

<style>
	.check-in {
		display: grid;
		width: min(100% - 2.5rem, 84rem);
		gap: 1.5rem clamp(2rem, 7vw, 7rem);
		margin-inline: auto;
		padding-block: clamp(6rem, 16svh, 11rem);
	}
	.copy > p {
		max-width: 32rem;
		margin-top: 1.5rem;
	}
	.outcome {
		min-height: 3.6em;
		color: var(--brand-salmon);
		font-family: var(--font-display);
		font-size: clamp(1.25rem, 2vw, 1.75rem);
		font-weight: 700;
		line-height: 1.2;
	}
	.form {
		width: min(100%, 27rem);
		justify-self: center;
	}
	@media (max-width: 51.99rem) {
		.outcome {
			order: 1;
		}
		.form {
			margin-top: 1.5rem;
		}
	}
	@media (min-width: 52rem) {
		.check-in {
			grid-template: 1fr 1fr / 1fr 1fr;
		}
		.copy {
			align-self: end;
		}
		.form {
			grid-area: 1 / 2 / 3;
		}
	}
</style>
