<script lang="ts">
	import ErrorPlace from '$lib/components/error-place.svelte';
	import PageHeader from '$lib/components/page-header.svelte';
</script>

<section class="flex h-full flex-col bg-background text-foreground">
	<PageHeader />
	<div class="grid min-h-0 flex-1 place-items-center overflow-y-auto pb-20"><ErrorPlace /></div>
</section>
