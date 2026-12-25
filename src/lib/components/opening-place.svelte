<script lang="ts">
	import { resolve } from '$app/paths';

	import EmptyPlace from '$lib/components/empty-place.svelte';
	import { Button } from '$lib/components/ui/button/index.js';
	import * as m from '$lib/paraglide/messages.js';

	/** The screen while this device's data opens, and the way out when it can't. */
	let { error = null }: { error?: string | null } = $props();
</script>

<div class="grid min-h-above-notice place-items-center bg-background text-foreground">
	{#if error}
		<EmptyPlace title={error} level={1} role="alert">
			<Button href={resolve('/recovery')}>{m.unreadable_open_recovery()}</Button>
		</EmptyPlace>
	{:else}
		<!-- The data usually opens at once, so the message only shows when it takes a while. -->
		<div class="opening"><EmptyPlace text={m.app_opening()} role="status" /></div>
	{/if}
</div>

<style>
	.opening {
		animation: appear var(--duration-fast) var(--ease-out) 400ms backwards;
	}
	@keyframes appear {
		from {
			opacity: 0;
		}
	}
</style>
