<script lang="ts">
	import { cn } from '$lib/utils.js';
	import type { HTMLSelectAttributes } from 'svelte/elements';
	import ChevronDownIcon from '@lucide/svelte/icons/chevron-down';

	type NativeSelectProps = Omit<HTMLSelectAttributes, 'size'> & {
		ref?: HTMLSelectElement | null;
		size?: 'sm' | 'default';
	};

	let {
		ref = $bindable(null),
		value = $bindable(),
		class: className,
		size = 'default',
		children,
		...restProps
	}: NativeSelectProps = $props();
</script>

<div
	class={cn('group/native-select relative w-fit has-[select:disabled]:opacity-60', className)}
	data-slot="native-select-wrapper"
	data-size={size}
>
	<select
		bind:value
		bind:this={ref}
		data-slot="native-select"
		data-size={size}
		class="h-11 w-full min-w-0 appearance-none rounded-control border-0 bg-field bg-none pr-10 pl-4 text-base font-normal transition-colors hover:bg-field-hover disabled:pointer-events-none data-[size=sm]:h-9 data-[size=sm]:pointer-coarse:h-11 data-[size=sm]:text-sm data-[size=sm]:font-medium"
		{...restProps}
	>
		{@render children?.()}
	</select>
	<ChevronDownIcon
		class="pointer-events-none absolute top-1/2 right-4 size-4 -translate-y-1/2 text-muted-foreground"
		aria-hidden
		data-slot="native-select-icon"
	/>
</div>
