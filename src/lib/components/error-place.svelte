<script lang="ts">
	import { resolve } from '$app/paths';
	import { page } from '$app/state';

	import EmptyPlace from '$lib/components/empty-place.svelte';
	import { Button } from '$lib/components/ui/button/index.js';
	import * as m from '$lib/paraglide/messages.js';

	/** What stands on the table when a page doesn't exist, isn't open to someone, or broke. */
	const notFound = $derived(page.status === 404);
</script>

<svelte:head>
	<title>{notFound ? m.app_page_not_found() : m.app_page_failed()} · Maal</title>
</svelte:head>

<EmptyPlace title={notFound ? m.app_page_not_found() : m.app_page_failed()} level={1}>
	{#if !notFound}
		<Button variant="secondary" onclick={() => window.location.reload()}>
			{m.menu_try_again()}
		</Button>
	{/if}
	<Button href={resolve('/plan')}>{m.household_back_to_meal_plan()}</Button>
</EmptyPlace>
