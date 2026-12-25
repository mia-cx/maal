<script lang="ts">
	import { Select as SelectPrimitive } from 'bits-ui';
	import { cn, type WithoutChild } from '$lib/utils.js';
	import ChevronDownIcon from '@lucide/svelte/icons/chevron-down';

	let {
		ref = $bindable(null),
		class: className,
		children,
		size = 'default',
		...restProps
	}: WithoutChild<SelectPrimitive.TriggerProps> & {
		size?: 'sm' | 'default';
	} = $props();
</script>

<SelectPrimitive.Trigger
	bind:ref
	role="combobox"
	aria-controls="select-content"
	data-slot="select-trigger"
	data-size={size}
	class={cn(
		'flex min-h-11 w-full min-w-0 items-center justify-between gap-2 rounded-control bg-field px-[min(1rem,4.5vw)] py-1.5 text-left text-base leading-tight font-normal wrap-anywhere transition-colors hover:bg-field-hover disabled:cursor-not-allowed disabled:opacity-60 data-placeholder:text-muted-foreground data-[size=sm]:min-h-9 data-[size=sm]:pointer-coarse:min-h-11 data-[size=sm]:w-fit data-[size=sm]:text-sm data-[size=sm]:font-medium [&_svg]:pointer-events-none [&_svg]:shrink-0',
		className
	)}
	{...restProps}
>
	<span class="min-w-0">{@render children?.()}</span>
	<ChevronDownIcon class="size-4 text-muted-foreground" />
</SelectPrimitive.Trigger>
