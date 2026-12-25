<script lang="ts">
	import { cn } from '$lib/utils.js';
	import { Textarea } from '$lib/components/ui/textarea/index.js';
	import type { ComponentProps } from 'svelte';

	let {
		ref = $bindable(null),
		value = $bindable(),
		class: className,
		...props
	}: ComponentProps<typeof Textarea> = $props();
</script>

<Textarea
	bind:ref
	class={cn(
		'flex-1 resize-none rounded-none bg-transparent outline-none! hover:bg-transparent',
		className
	)}
	bind:value
	{...props}
	data-slot="input-group-control"
/>
