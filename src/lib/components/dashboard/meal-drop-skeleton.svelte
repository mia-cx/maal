<script lang="ts">
	import MealPlanCard from './meal-plan-card.svelte';
	import type { Meal, MealCardLayout } from './schedule-types';

	/** The place laid for the meal being dragged. It takes exactly the room the meal will take. */
	let {
		meal,
		layout = 'column',
		solo = false,
		class: className
	}: {
		meal?: Meal | null;
		layout?: MealCardLayout;
		solo?: boolean;
		class?: string;
	} = $props();
</script>

{#if meal}
	<div
		aria-hidden="true"
		data-meal-drop-skeleton
		class={['pointer-events-none min-w-0', className]}
	>
		<MealPlanCard {meal} {layout} {solo} ghost class="h-full" />
	</div>
{/if}
