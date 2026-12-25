<script lang="ts">
	import MealCheckInForm from '$lib/components/dashboard/meal-check-in-form.svelte';
	import type { MealCheckInPayload } from '$lib/components/dashboard/schedule-types.js';
	import * as m from '$lib/paraglide/messages';
	import { checkInMeal } from './sample-week';

	const meal = checkInMeal();
	let saved = $state<MealCheckInPayload | null>(null);
	const outcome = $derived(
		!saved
			? ''
			: !saved.cooked
				? m.landing_check_in_skipped()
				: saved.cookTime && saved.cookTime !== meal.cookTimeMinutes
					? m.landing_check_in_minutes({ dish: meal.title, minutes: saved.cookTime })
					: m.landing_check_in_saved()
	);
</script>

<section class="check-in">
	<div class="copy">
		<h2>{m.landing_check_in_title()}</h2>
		<p>{m.landing_check_in_body()}</p>
	</div>
	<p class="outcome" role="status">{outcome}</p>
	<div class="form">
		<MealCheckInForm {meal} canReportCookTime onsubmit={(payload) => void (saved = payload)} />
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
