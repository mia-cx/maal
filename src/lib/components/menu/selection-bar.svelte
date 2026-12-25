<script lang="ts">
	import type { Snippet } from 'svelte';
	import XIcon from '@lucide/svelte/icons/x';

	import * as m from '$lib/paraglide/messages';

	/** What to do with the ticked recipes. It floats, so nothing moves when the first one is ticked. */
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

	const shown = $derived(count > 0);
	$effect(() => {
		if (shown) return () => (height = 0);
	});
</script>

{#if shown}
	<div
		bind:clientHeight={height}
		class="pointer-events-none absolute inset-x-0 bottom-[calc(env(safe-area-inset-bottom)+1rem)] z-30 flex flex-col items-center gap-2 px-3"
	>
		{#if error}
			<p
				role="alert"
				class="pointer-events-auto max-w-full rounded-control bg-popover px-5 py-2.5 text-sm text-destructive shadow-float dark:ring-1 dark:ring-border"
			>
				{error}
			</p>
		{/if}
		<div
			role="group"
			aria-label={m.menu_selected_count({ count })}
			class="pointer-events-auto flex max-w-full flex-wrap items-center justify-center gap-1 rounded-surface bg-foreground p-1.5 text-background shadow-float [&_button]:text-background max-sm:[&_[data-slot=button]]:px-3 [&_button:hover]:bg-background/15"
		>
			<p class="pr-1 pl-3 text-sm font-semibold tabular-nums sm:px-4" aria-live="polite">
				{m.menu_selected_count({ count })}
			</p>
			{@render children()}
			<button
				type="button"
				aria-label={m.menu_deselect_all()}
				title={m.menu_deselect_all()}
				class="grid size-11 shrink-0 place-items-center rounded-full transition-colors"
				onclick={onclear}
			>
				<XIcon class="size-5" />
			</button>
		</div>
	</div>
{/if}
