<script lang="ts">
	import Plus from '@lucide/svelte/icons/plus';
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
	class="flex min-h-14 w-full items-center justify-center gap-1 rounded-2xl border border-dashed border-foreground/20 font-heading text-sm font-bold text-muted-foreground hover:border-foreground/50 hover:bg-muted/50 hover:text-foreground"
	onclick={addMeal}
>
	<Plus size={16} />
	{m.plan_add_meal()}
</button>
