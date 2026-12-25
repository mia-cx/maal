<script lang="ts">
	import { RadioGroup as RadioGroupPrimitive } from 'bits-ui';
	import { cn, type WithoutChildrenOrChild } from '$lib/utils.js';

	let {
		ref = $bindable(null),
		class: className,
		...restProps
	}: WithoutChildrenOrChild<RadioGroupPrimitive.ItemProps> = $props();
</script>

<RadioGroupPrimitive.Item
	bind:ref
	data-slot="radio-group-item"
	class={cn(
		'peer relative flex aspect-square size-5 shrink-0 rounded-full border-2 border-muted-foreground/60 transition-colors after:absolute after:-inset-3 hover:border-foreground disabled:cursor-not-allowed disabled:opacity-50 data-checked:border-foreground',
		className
	)}
	{...restProps}
>
	{#snippet children({ checked })}
		<div data-slot="radio-group-indicator" class="grid size-full place-items-center">
			{#if checked}
				<span class="size-2.5 rounded-full bg-foreground"></span>
			{/if}
		</div>
	{/snippet}
</RadioGroupPrimitive.Item>
