<script lang="ts">
	import MinusIcon from '@lucide/svelte/icons/minus';
	import PlusIcon from '@lucide/svelte/icons/plus';

	let {
		value,
		label,
		min = 0,
		max = 99,
		onchange
	}: {
		value: number;
		label: string;
		min?: number;
		max?: number;
		onchange: (value: number) => void;
	} = $props();
</script>

<div class="flex items-center" role="group" aria-label={label}>
	<button
		type="button"
		class="step"
		aria-label="One less, {label}"
		aria-disabled={value <= min}
		onclick={() => value > min && onchange(value - 1)}><MinusIcon class="size-4" /></button
	>
	<output class="w-9 text-center text-xl font-bold tabular-nums">{value}</output>
	<button
		type="button"
		class="step"
		aria-label="One more, {label}"
		aria-disabled={value >= max}
		onclick={() => value < max && onchange(value + 1)}><PlusIcon class="size-4" /></button
	>
</div>

<style>
	output {
		font-family: var(--font-display);
	}
	.step {
		display: grid;
		width: 2.75rem;
		height: 2.75rem;
		place-items: center;
		border-radius: 999px;
		background: var(--muted);
	}
	.step:hover {
		background: var(--accent);
	}
	.step[aria-disabled='true'] {
		opacity: 0.35;
	}
</style>
