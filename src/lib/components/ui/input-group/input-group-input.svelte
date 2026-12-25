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

<!-- The group draws the focus ring, around the whole field. The `!` holds in a production build, where
the minifier merges the ring rules in layout.css and makes them stronger than they are written. -->
<Input
	bind:ref
	class={cn(
		'outline-none! rounded-none border-0 bg-transparent shadow-none ring-0 focus-visible:ring-0 aria-invalid:ring-0 dark:bg-transparent flex-1',
		className
	)}
	bind:value
	{...props}
	data-slot="input-group-control"
/>
