<script lang="ts">
	import * as m from '$lib/paraglide/messages';
	import PreviewPage from '$lib/components/preview-page.svelte';
</script>

<svelte:head>
	<title>{m.app_pantry_maal()}</title>
</svelte:head>

<PreviewPage title={m.app_pantry()} message={m.app_pantry_not_ready()} />
