<script lang="ts">
	import MealPlanCard from './meal-plan-card.svelte';
	import type { Meal } from './schedule-types';

	let { meal, x, y }: { meal: Meal | null; x: number; y: number } = $props();
</script>

{#if meal}
	<div
		class="pointer-events-none fixed z-[80] w-60 -translate-x-1/2 -translate-y-1/2 rotate-[1.5deg] scale-[1.03] opacity-95 drop-shadow-2xl"
		style:left={`${x}px`}
		style:top={`${y}px`}
	>
		<MealPlanCard
			{meal}
			density="summary"
			class="ring-2 ring-[var(--brand-salmon)]/75 rounded-xl"
		/>
	</div>
{/if}
