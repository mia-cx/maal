<script lang="ts">
	import * as m from '$lib/paraglide/messages';

	/** How many damaged records of each kind a list left out. Shows nothing when there are none. */
	let {
		recipes = 0,
		meals = 0,
		checkIns = 0
	}: { recipes?: number; meals?: number; checkIns?: number } = $props();

	const sentences = $derived(
		[
			recipes === 1 ? m.unreadable_recipe_singular() : '',
			recipes > 1 ? m.unreadable_recipe_plural({ count: recipes }) : '',
			meals === 1 ? m.unreadable_meal_singular() : '',
			meals > 1 ? m.unreadable_meal_plural({ count: meals }) : '',
			checkIns === 1 ? m.unreadable_check_in_singular() : '',
			checkIns > 1 ? m.unreadable_check_in_plural({ count: checkIns }) : ''
		].filter(Boolean)
	);
</script>

{#if sentences.length > 0}
	<div
		role="status"
		class="flex shrink-0 flex-wrap gap-x-2 border-b border-border bg-secondary px-4 py-2 text-sm text-muted-foreground"
	>
		{#each sentences as sentence (sentence)}
			<p>{sentence}</p>
		{/each}
		<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -->
		<a class="text-foreground underline underline-offset-4" href="/recovery"
			>{m.unreadable_open_recovery()}</a
		>
	</div>
{/if}
