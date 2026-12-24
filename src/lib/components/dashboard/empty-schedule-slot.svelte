<script lang="ts">
	import * as m from '$lib/paraglide/messages';
	import type { MealAddHandler } from './schedule-types';

	let { date, onaddmeal }: { date?: string; onaddmeal?: MealAddHandler } = $props();

	const addMeal = (event: MouseEvent) => {
		event.stopPropagation();
		onaddmeal?.(date);
	};
</script>

<button
	type="button"
	class="flex min-h-16 w-full items-center justify-center rounded-xl border border-dashed border-transparent px-3 py-4 text-center text-xs text-muted-foreground/75 transition-[border-color,background-color,color] duration-[var(--duration-quick)] hover:border-border hover:bg-surface-subtle/60 hover:text-foreground focus-visible:border-border focus-visible:text-foreground"
	ondblclick={addMeal}
>
	{m.app_no_meals_planned()}
</button>
