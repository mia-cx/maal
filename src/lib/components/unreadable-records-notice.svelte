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
		class="mx-3 mb-2 flex shrink-0 flex-wrap gap-x-3 gap-y-1 rounded-control bg-field px-5 py-3 text-sm leading-snug md:mx-5"
	>
		{#each sentences as sentence (sentence)}
			<p>{sentence}</p>
		{/each}
		<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -->
		<a class="font-semibold underline underline-offset-4" href="/recovery"
			>{m.unreadable_open_recovery()}</a
		>
	</div>
{/if}
