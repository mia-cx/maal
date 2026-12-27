<script lang="ts">
	import { cn, type WithoutChildrenOrChild } from '$lib/utils.js';
	import DropdownMenuPortal from './dropdown-menu-portal.svelte';
	import { DropdownMenu as DropdownMenuPrimitive } from 'bits-ui';
	import type { ComponentProps } from 'svelte';

	let {
		ref = $bindable(null),
		sideOffset = 4,
		collisionPadding = 8,
		align = 'start',
		portalProps,
		class: className,
		...restProps
	}: DropdownMenuPrimitive.ContentProps & {
		portalProps?: WithoutChildrenOrChild<ComponentProps<typeof DropdownMenuPortal>>;
	} = $props();
</script>

<DropdownMenuPortal {...portalProps}>
	<DropdownMenuPrimitive.Content
		bind:ref
		data-slot="dropdown-menu-content"
		{sideOffset}
		{collisionPadding}
		{align}
		class={cn(
			'origin-(--bits-dropdown-menu-content-transform-origin) transition-none max-h-(--bits-dropdown-menu-content-available-height) min-w-44 max-w-[calc(100vw-1rem)] overflow-x-hidden wrap-anywhere overflow-y-auto p-1.5 outline-none z-50 rounded-surface bg-popover text-popover-foreground shadow-float dark:ring-1 dark:ring-border data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95 duration-150',
			className
		)}
		{...restProps}
	/>
</DropdownMenuPortal>
