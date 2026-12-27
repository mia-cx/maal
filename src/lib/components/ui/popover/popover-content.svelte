<script lang="ts">
	import { Popover as PopoverPrimitive } from 'bits-ui';
	import PopoverPortal from './popover-portal.svelte';
	import { cn, type WithoutChildrenOrChild } from '$lib/utils.js';
	import type { ComponentProps } from 'svelte';

	let {
		ref = $bindable(null),
		class: className,
		sideOffset = 4,
		collisionPadding = 8,
		align = 'center',
		portalProps,
		...restProps
	}: PopoverPrimitive.ContentProps & {
		portalProps?: WithoutChildrenOrChild<ComponentProps<typeof PopoverPortal>>;
	} = $props();
</script>

<PopoverPortal {...portalProps}>
	<PopoverPrimitive.Content
		bind:ref
		data-slot="popover-content"
		{sideOffset}
		{collisionPadding}
		{align}
		class={cn(
			'flex max-h-(--bits-popover-content-available-height) w-72 max-w-[calc(100vw-1rem)] overflow-y-auto origin-(--bits-popover-content-transform-origin) transition-none flex-col gap-4 p-4 text-[0.9375rem] outline-hidden z-50 rounded-surface bg-popover text-popover-foreground shadow-float dark:ring-1 dark:ring-border data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95 duration-150',
			className
		)}
		{...restProps}
	/>
</PopoverPortal>
