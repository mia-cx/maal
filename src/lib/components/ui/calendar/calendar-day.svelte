<script lang="ts">
	import { cn } from '$lib/utils.js';
	import { Calendar as CalendarPrimitive } from 'bits-ui';

	let {
		ref = $bindable(null),
		class: className,
		...restProps
	}: CalendarPrimitive.DayProps = $props();
</script>

<CalendarPrimitive.Day
	bind:ref
	class={cn(
		'flex size-(--cell-size) items-center justify-center rounded-full p-0 leading-none font-medium whitespace-nowrap tabular-nums select-none',
		'not-data-selected:hover:bg-field',
		'[&[data-today]:not([data-selected])]:bg-brand [&[data-today]:not([data-selected])]:text-white',
		'data-[selected]:bg-foreground data-[selected]:text-background',
		'[&[data-outside-month]:not([data-selected])]:text-muted-foreground',
		'data-[disabled]:pointer-events-none data-[disabled]:opacity-50',
		className
	)}
	{...restProps}
/>
