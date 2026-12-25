<script lang="ts">
	import { cn, type WithElementRef } from '$lib/utils.js';
	import type { HTMLAttributes } from 'svelte/elements';

	let {
		ref = $bindable(null),
		class: className,
		children,
		...props
	}: WithElementRef<HTMLAttributes<HTMLDivElement>> = $props();
</script>

<div
	bind:this={ref}
	data-slot="input-group"
	role="group"
	class={cn(
		'group/input-group relative flex h-11 w-full min-w-0 items-center rounded-control bg-field transition-colors hover:bg-field-hover has-[>textarea]:h-auto',
		className
	)}
	{...props}
>
	{@render children?.()}
</div>
