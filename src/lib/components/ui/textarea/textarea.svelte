<script lang="ts">
	import { cn, type WithElementRef, type WithoutChildren } from '$lib/utils.js';
	import type { HTMLTextareaAttributes } from 'svelte/elements';

	let {
		ref = $bindable(null),
		value = $bindable(),
		class: className,
		'data-slot': dataSlot = 'textarea',
		...restProps
	}: WithoutChildren<WithElementRef<HTMLTextareaAttributes>> = $props();
</script>

<textarea
	bind:this={ref}
	data-slot={dataSlot}
	class={cn(
		'flex field-sizing-content min-h-24 w-full resize-none rounded-control border-0 bg-field px-4 py-2.5 text-base leading-snug font-normal transition-colors placeholder:text-muted-foreground hover:bg-field-hover disabled:cursor-not-allowed disabled:opacity-60 aria-invalid:bg-destructive/10',
		className
	)}
	bind:value
	{...restProps}></textarea>
