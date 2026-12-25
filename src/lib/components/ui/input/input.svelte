<script lang="ts" module>
	/**
	 * Every field is a filled pill, 44px high. The text is 16px, so a phone never zooms in on it.
	 * An example in an empty field can't wrap, so with large text it stops growing at the phone's width.
	 */
	export const fieldClass =
		'h-11 w-full min-w-0 rounded-control border-0 bg-field px-[min(1rem,4.5vw)] text-base font-normal transition-colors placeholder:text-[length:min(1em,6vw)] placeholder:text-muted-foreground hover:bg-field-hover disabled:cursor-not-allowed disabled:opacity-60 aria-invalid:bg-destructive/10';
</script>

<script lang="ts">
	import type { HTMLInputAttributes, HTMLInputTypeAttribute } from 'svelte/elements';
	import { cn, type WithElementRef } from '$lib/utils.js';

	type InputType = Exclude<HTMLInputTypeAttribute, 'file'>;

	type Props = WithElementRef<
		Omit<HTMLInputAttributes, 'type'> &
			({ type: 'file'; files?: FileList } | { type?: InputType; files?: undefined })
	>;

	let {
		ref = $bindable(null),
		value = $bindable(),
		type,
		files = $bindable(),
		class: className,
		'data-slot': dataSlot = 'input',
		...restProps
	}: Props = $props();
</script>

{#if type === 'file'}
	<input
		bind:this={ref}
		data-slot={dataSlot}
		class={cn(fieldClass, className)}
		type="file"
		bind:files
		bind:value
		{...restProps}
	/>
{:else}
	<input
		bind:this={ref}
		data-slot={dataSlot}
		class={cn(fieldClass, className)}
		{type}
		bind:value
		{...restProps}
	/>
{/if}
