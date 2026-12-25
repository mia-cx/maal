<script lang="ts">
	import type { Snippet } from 'svelte';

	import MealPlate from '$lib/components/dashboard/meal-plate.svelte';
	import { cn } from '$lib/utils.js';

	/** A screen or list with nothing on it yet: a laid place, one sentence, and one thing to do. */
	let {
		title,
		text,
		level = 2,
		role,
		class: className,
		children
	}: {
		title?: string;
		text?: string;
		/** The heading's level: 1 where nothing else names the screen. */
		level?: 1 | 2;
		role?: 'alert' | 'status';
		class?: string;
		children?: Snippet;
	} = $props();
</script>

<div
	{role}
	class={cn(
		'mx-auto grid max-w-md justify-items-center gap-3 px-[min(1.5rem,6.2vw)] py-10 text-center',
		className
	)}
>
	<MealPlate state="setting" class="w-36" />
	{#if title}
		<svelte:element this={`h${level}`} class="text-2xl leading-tight tracking-tight text-balance">
			{title}
		</svelte:element>
	{/if}
	{#if text}<p class="text-base text-pretty text-muted-foreground">{text}</p>{/if}
	{#if children}
		<div class="mt-2 flex flex-wrap justify-center gap-2">{@render children()}</div>
	{/if}
</div>
