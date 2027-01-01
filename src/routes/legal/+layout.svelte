<script lang="ts">
	import { browser } from '$app/env';
	import type { Snippet } from 'svelte';

	let { children }: { children: Snippet } = $props();
</script>

<!-- The server knows the browser language. Only the device knows the reader's choice and profile. -->
{#if browser}
	{@render children()}
{:else}
	<div class="from-server">{@render children()}</div>
{/if}

<style>
	@media (scripting: enabled) {
		.from-server {
			display: none;
		}
	}
</style>
