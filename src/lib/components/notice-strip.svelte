<script lang="ts">
	import type { Snippet } from 'svelte';

	import { resolve } from '$app/paths';
	import * as m from '$lib/paraglide/messages.js';

	/** Something to know about the screen below it. It stands between a screen's header and its content. */
	let {
		role = 'status',
		recovery = false,
		children
	}: {
		role?: 'status' | 'alert';
		/** Links to the page that saves readable data. */
		recovery?: boolean;
		children: Snippet;
	} = $props();
</script>

<div
	{role}
	class="mx-3 mb-2 flex shrink-0 flex-wrap gap-x-3 gap-y-1 rounded-control bg-field px-5 py-3 text-sm leading-snug @min-[52rem]/dashboard-main:mx-5"
>
	{@render children()}
	{#if recovery}
		<a class="touch-target font-semibold underline underline-offset-4" href={resolve('/recovery')}
			>{m.unreadable_open_recovery()}</a
		>
	{/if}
</div>
