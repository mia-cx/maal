<script lang="ts">
	import type { Snippet } from 'svelte';
	import type { HTMLAttributes } from 'svelte/elements';
	import XIcon from '@lucide/svelte/icons/x';

	/** A few buttons about the recipes on screen. It floats, so nothing moves when it appears. */
	let {
		label,
		closeLabel,
		error = null,
		height = $bindable(0),
		onclose,
		children,
		...rest
	}: {
		/** What the buttons are about. The bar is there for as long as there is one. */
		label: string | null;
		closeLabel: string;
		/** What it covers at the bottom, in pixels, so the list can end above it. */
		height?: number;
		/** Why the last action didn't work. */
		error?: string | null;
		onclose: () => void;
		children: Snippet;
	} & HTMLAttributes<HTMLDivElement> = $props();

	const shown = $derived(label !== null);
	$effect(() => {
		if (shown) return () => (height = 0);
	});
</script>

{#if shown}
	<div
		bind:clientHeight={height}
		class="pointer-events-none absolute inset-x-0 bottom-[calc(env(safe-area-inset-bottom)+1rem)] z-30 flex animate-in flex-col items-center gap-2 px-3 duration-(--duration-fast) ease-(--ease-smooth-out) fade-in-0 slide-in-from-bottom-2"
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
			aria-label={label}
			class="pointer-events-auto flex max-w-full flex-wrap items-center justify-center gap-1 rounded-surface bg-foreground p-1.5 text-background shadow-float [&_button]:text-background max-sm:[&_[data-slot=button]]:px-3 [&_button:hover]:bg-background/15"
			{...rest}
		>
			<p class="pr-1 pl-3 text-sm font-semibold tabular-nums sm:px-4" aria-live="polite">{label}</p>
			{@render children()}
			<button
				type="button"
				aria-label={closeLabel}
				title={closeLabel}
				class="grid size-11 shrink-0 place-items-center rounded-full transition-colors"
				onclick={onclose}
			>
				<XIcon class="size-5" />
			</button>
		</div>
	</div>
{/if}
