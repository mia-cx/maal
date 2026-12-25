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

<!-- The group draws the focus ring, as in input-group-input.svelte. -->
<Textarea
	bind:ref
	class={cn(
		'outline-none! rounded-none border-0 bg-transparent py-2 shadow-none ring-0 focus-visible:ring-0 aria-invalid:ring-0 dark:bg-transparent flex-1 resize-none',
		className
	)}
	bind:value
	{...props}
	data-slot="input-group-control"
/>
