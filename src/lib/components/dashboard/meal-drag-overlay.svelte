<script lang="ts">
	import type { MealDrag } from './meal-drag.svelte';
	import MealPlate from './meal-plate.svelte';
	import { cookMinutes } from './meal-time';

	let { drag }: { drag: MealDrag } = $props();
</script>

{#if drag.meal}
	<div
		class="pointer-events-none fixed top-0 left-0 z-[80] w-28"
		style:transform="translate({drag.x}px, {drag.y}px) translate(-50%, -58%)"
	>
		<div class="carried" style:rotate="{drag.tilt}deg">
			<MealPlate
				title={drag.meal.title}
				image={drag.meal.image}
				cookMinutes={cookMinutes(drag.meal)}
				vessel={drag.meal.batch?.role === 'leftover' ? 'box' : drag.meal.batch ? 'pot' : 'plate'}
				class="w-full"
			/>
		</div>
	</div>
{/if}

<style>
	.carried {
		filter: drop-shadow(0 14px 12px var(--plate-lift));
		transition: rotate var(--duration-quick) var(--ease-out);
	}
	@media (prefers-reduced-motion: reduce) {
		.carried {
			rotate: none !important;
		}
	}
</style>
