<script lang="ts">
	import { browser } from '$app/env';
	import { getLocale } from '$lib/paraglide/runtime';
	import type { Snippet } from 'svelte';

	let { children }: { children: Snippet } = $props();

	// Keep the reader's place when the app starts. Only replace a page in another language.
	const language = getLocale();
	const replace = browser && document.querySelector<HTMLElement>('.from-server')?.lang !== language;
</script>

{#if replace}
	{@render children()}
{:else}
	<div class="from-server" lang={language}>{@render children()}</div>
{/if}

<style>
	:global(.waiting-for-language) .from-server {
		visibility: hidden;
	}
</style>
