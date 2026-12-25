<script lang="ts">
	import type { Snippet } from 'svelte';
	import Footer from './footer.svelte';
	import SiteHeader from './site-header.svelte';

	let { children }: { children: Snippet } = $props();
	let scroller = $state<HTMLElement>();
</script>

<div
	bind:this={scroller}
	class="h-svh scroll-pt-28 overflow-x-clip overflow-y-auto overscroll-y-none scroll-smooth bg-background text-foreground"
>
	<div class="overflow-x-clip bg-background text-foreground">
		<SiteHeader {scroller} />
		{@render children()}
		<Footer />
	</div>
</div>

<style>
	div {
		--page-scroll: --shell;
		scroll-timeline: --shell block;
	}
	div div {
		scroll-timeline: none;
	}
</style>
