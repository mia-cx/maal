<script lang="ts">
	import * as m from '$lib/paraglide/messages';
	import PreviewPage from '$lib/components/preview-page.svelte';
</script>

<svelte:head>
	<title>{m.app_grocery_rollup_maal()}</title>
</svelte:head>

<PreviewPage title={m.app_grocery_rollup()} message={m.app_groceries_not_ready()} />
