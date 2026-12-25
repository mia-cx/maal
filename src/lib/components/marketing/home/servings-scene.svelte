<script lang="ts">
	import MealIngredients from '$lib/components/dashboard/meal-ingredients.svelte';
	import MealPlate from '$lib/components/dashboard/meal-plate.svelte';
	import { tomatoPasta } from './sample-week';

	const seats = 12;
	let servings = $state(2);
</script>

<section class="servings">
	<div class="table" aria-hidden="true">
		{#each { length: seats }, seat (seat)}
			<MealPlate
				title={tomatoPasta.title}
				image={tomatoPasta.image}
				state={seat < servings ? 'served' : 'setting'}
				class="w-full"
			/>
		{/each}
	</div>
	<div class="copy">
		<h2>Two for dinner. No, six.</h2>
		<p>Change who's eating and the ingredients follow.</p>
		<div class="list">
			<MealIngredients ingredients={tomatoPasta.ingredients} baseServings={2} bind:servings />
		</div>
	</div>
</section>

<style>
	.servings {
		display: grid;
		width: min(100% - 2.5rem, 84rem);
		align-items: center;
		gap: 3rem clamp(2rem, 7vw, 7rem);
		margin-inline: auto;
		padding-block: clamp(6rem, 16svh, 11rem);
	}
	.table {
		display: grid;
		grid-template-columns: repeat(4, minmax(0, 1fr));
		gap: clamp(0.5rem, 1.6vw, 1.25rem);
	}
	.copy > p {
		margin-top: 1.5rem;
	}
	.list {
		max-width: 30rem;
		margin-top: 2.5rem;
	}
	@media (min-width: 52rem) {
		.servings {
			grid-template-columns: 1fr 1fr;
		}
	}
</style>
