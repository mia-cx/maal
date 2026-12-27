<script lang="ts">
	import MealIngredients from '$lib/components/dashboard/meal-ingredients.svelte';
	import MealPlate from '$lib/components/dashboard/meal-plate.svelte';
	import * as m from '$lib/paraglide/messages';
	import { getLocale } from '$lib/paraglide/runtime';
	import { displayIngredients } from '$lib/recipes/ingredient-display';
	import { emptyTaxonomyPreferences } from '$lib/taxonomy/empty-preferences';
	import { sampleDish } from './sample-week';

	const tomatoPasta = sampleDish('pasta');
	const seats = 12;
	const recipeServings = 2;
	let servings = $state(recipeServings);
	const ingredients = $derived(
		displayIngredients(tomatoPasta.ingredients, {
			preferences: emptyTaxonomyPreferences(getLocale()),
			language: getLocale(),
			scale: servings / recipeServings
		})
	);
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
		<h2>{m.landing_servings_title()}</h2>
		<div class="list">
			<MealIngredients {ingredients} bind:servings />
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
