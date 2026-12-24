<script lang="ts">
	import * as m from '$lib/paraglide/messages';
	import { cn } from '$lib/utils.js';
	import MealPlate from './meal-plate.svelte';
	import type { MealAddHandler, MealCardLayout } from './schedule-types';

	/** An empty place at the table. Choosing it plans a meal for that day. */
	let {
		date,
		layout = 'column',
		onaddmeal
	}: { date?: string; layout?: MealCardLayout; onaddmeal?: MealAddHandler } = $props();

	const addMeal = (event: MouseEvent) => {
		event.stopPropagation();
		onaddmeal?.(date);
	};
</script>

<button
	type="button"
	class={cn(
		'empty-place flex w-full gap-2 rounded-2xl text-left text-sm font-medium text-muted-foreground transition-colors hover:text-foreground',
		layout === 'feature' ? 'items-center gap-4 sm:gap-7' : 'flex-col'
	)}
	onclick={addMeal}
>
	<MealPlate state="setting" class={layout === 'feature' ? 'w-24 sm:w-36' : 'w-[7.25rem] -ml-1'} />
	{m.plan_a_meal()}
</button>

<style>
	.empty-place :global(.plate) {
		transition: scale var(--duration-fast) var(--ease-smooth-out);
	}
	.empty-place:hover :global(.plate) {
		--place-setting: var(--brand-salmon);
		scale: 1.04;
	}
	@media (prefers-reduced-motion: reduce) {
		.empty-place :global(.plate) {
			transition: none;
		}
	}
</style>
