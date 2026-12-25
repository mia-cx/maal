<script lang="ts">
	import * as m from '$lib/paraglide/messages';
	import NoticeStrip from '$lib/components/notice-strip.svelte';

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
	<NoticeStrip recovery>
		{#each sentences as sentence (sentence)}
			<p>{sentence}</p>
		{/each}
	</NoticeStrip>
{/if}
