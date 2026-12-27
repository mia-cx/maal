<script lang="ts">
	import type { Snippet } from 'svelte';

	import * as m from '$lib/paraglide/messages';
	import FloatingBar from './floating-bar.svelte';

	/** What to do with the ticked recipes. */
	let {
		count,
		error = null,
		height = $bindable(0),
		onclear,
		children
	}: {
		count: number;
		/** What it covers at the bottom, in pixels, so the list can end above it. */
		height?: number;
		/** Why the last action didn't work. */
		error?: string | null;
		onclear: () => void;
		children: Snippet;
	} = $props();
</script>

<FloatingBar
	bind:height
	label={count > 0 ? m.menu_selected_count({ count }) : null}
	closeLabel={m.menu_deselect_all()}
	{error}
	onclose={onclear}
	{children}
/>
