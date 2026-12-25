<script lang="ts">
	import type { Snippet } from 'svelte';
	import type { HTMLAttributes } from 'svelte/elements';

	/** Something that happened in the background. It floats in the corner, above the meal plan's tray. */
	let {
		title,
		children,
		actions,
		...rest
	}: {
		title: string;
		/** What it means, in a sentence or two. */
		children?: Snippet;
		actions?: Snippet;
	} & Omit<HTMLAttributes<HTMLElement>, 'title'> = $props();
</script>

<aside
	class="notice fixed right-3 z-[100] grid w-[min(24rem,calc(100vw-1.5rem))] gap-4 rounded-surface bg-popover p-5 text-popover-foreground shadow-float dark:ring-1 dark:ring-border"
	aria-live="polite"
	{...rest}
>
	<div class="grid gap-1.5">
		<p class="font-display text-base leading-snug font-bold text-balance">{title}</p>
		{#if children}
			<div class="grid gap-1 text-sm leading-relaxed text-muted-foreground">
				{@render children()}
			</div>
		{/if}
	</div>
	{#if actions}<div class="flex flex-wrap gap-2">{@render actions()}</div>{/if}
</aside>

<style>
	.notice {
		bottom: calc(env(safe-area-inset-bottom) + 0.75rem);
	}
	:global(body:has([data-meal-drop-kind='pool'])) .notice {
		bottom: calc(env(safe-area-inset-bottom) + 9.5rem);
	}
	@media (min-width: 56rem) {
		:global(body:has([data-meal-drop-kind='pool'])) .notice {
			bottom: 6.75rem;
		}
	}
</style>
