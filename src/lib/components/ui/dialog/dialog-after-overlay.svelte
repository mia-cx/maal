<script lang="ts">
	import type { Snippet } from 'svelte';

	import { afterPaint } from '$lib/after-paint.js';

	/**
	 * Draws a big dialog one frame after its overlay. The dialog takes a slow computer a while, and the
	 * overlay already answers the tap.
	 */
	let { open, children }: { open: boolean; children: Snippet } = $props();

	let overlayDrawn = $state(false);

	$effect(() => {
		if (open) return afterPaint(() => (overlayDrawn = true));
		overlayDrawn = false;
	});
</script>

<!-- A closed dialog stays, because it still has to animate away. -->
{#if !open || overlayDrawn}{@render children()}{/if}
