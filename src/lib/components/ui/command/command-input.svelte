<script lang="ts">
	import { Command as CommandPrimitive } from 'bits-ui';
	import { cn } from '$lib/utils.js';
	import * as InputGroup from '$lib/components/ui/input-group/index.js';
	import SearchIcon from '@lucide/svelte/icons/search';

	let {
		ref = $bindable(null),
		class: className,
		value = $bindable(''),
		...restProps
	}: CommandPrimitive.InputProps = $props();
</script>

<div data-slot="command-input-wrapper" class="pb-1.5">
	<InputGroup.Root>
		<CommandPrimitive.Input
			{value}
			data-slot="command-input"
			class={cn('w-full disabled:cursor-not-allowed disabled:opacity-50', className)}
			{...restProps}
		>
			{#snippet child({ props })}
				<!-- Without results there is no list to point to, so none is open either. -->
				<InputGroup.Input
					{...props}
					aria-expanded={props['aria-controls'] !== undefined}
					bind:value
					bind:ref
				/>
			{/snippet}
		</CommandPrimitive.Input>
		<InputGroup.Addon>
			<SearchIcon class="size-4 shrink-0" />
		</InputGroup.Addon>
	</InputGroup.Root>
</div>
