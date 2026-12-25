<script lang="ts">
	import { cn } from '$lib/utils.js';
	import type { ComponentProps } from 'svelte';
	import { Input } from '$lib/components/ui/input/index.js';

	let {
		ref = $bindable(null),
		value = $bindable(),
		class: className,
		...props
	}: ComponentProps<typeof Input> = $props();
</script>

<Input
	bind:ref
	class={cn('flex-1 rounded-none bg-transparent outline-none! hover:bg-transparent', className)}
	bind:value
	{...props}
	data-slot="input-group-control"
/>
