<script lang="ts">
	import LegalShell from '$lib/components/legal/legal-shell.svelte';
	import type { PageData } from './$types';

	let { data }: { data: PageData } = $props();
</script>

<svelte:head>
	<title>{data.document.title} · Maal</title>
	<meta name="description" content={data.document.description} />
</svelte:head>

<LegalShell document={data.document} content={data.content} />
