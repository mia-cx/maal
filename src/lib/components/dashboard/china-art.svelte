<script lang="ts">
	import type { China } from './china';
	import { letterCentre, measureLetter } from './monogram.svelte';

	/** The painted face of a plate, drawn around 0,0 inside a radius of 46. It decorates the plate and never pictures the food. */
	let { china }: { china: China } = $props();

	const letterSize = 40;
	const centre = $derived(letterCentre(china.monogram));
	$effect(() => void measureLetter(china.monogram));

	const turns = (count: number) =>
		Array.from({ length: count }, (_, index) => (index * 360) / count);
</script>

<g class:glazed={china.glazed} class="china">
	{#if china.glazed}<circle class="glaze" r="46" />{/if}
	{#if china.pattern === 'bands'}
		<circle class="line" r="40" stroke-width="6" />
		<circle class="line" r="33" stroke-width="1.6" />
	{:else if china.pattern === 'dots'}
		{#each turns(20) as turn (turn)}<circle
				class="shape"
				cy="-39.5"
				r="2.9"
				transform="rotate({turn})"
			/>{/each}
		<circle class="line" r="32.5" stroke-width="1.4" />
	{:else if china.pattern === 'petals'}
		{#each turns(16) as turn (turn)}
			<path
				class="line"
				stroke-width="2.2"
				d="M-7.4-33.5C-7.4-44.5 7.4-44.5 7.4-33.5"
				transform="rotate({turn})"
			/>
		{/each}
	{:else if china.pattern === 'checks'}
		<circle class="line" r="41.5" stroke-width="5.5" pathLength="48" stroke-dasharray="1 1" />
		<circle
			class="line"
			r="36"
			stroke-width="5.5"
			pathLength="48"
			stroke-dasharray="1 1"
			stroke-dashoffset="1"
		/>
	{:else if china.pattern === 'rays'}
		{#each turns(36) as turn, index (turn)}
			<line
				class="line"
				stroke-width="2.2"
				y1="-43.5"
				y2={index % 2 ? -37 : -32.5}
				transform="rotate({turn})"
			/>
		{/each}
	{:else}
		{#each turns(18) as turn (turn)}
			<path
				class="shape"
				d="M0-44.5C4-40 4-36 0-32-4-36-4-40 0-44.5Z"
				transform="rotate({turn}) rotate(28 0 -38)"
			/>
		{/each}
	{/if}
	{#if centre}
		<text class="monogram" x={-centre.x * letterSize} y={-centre.y * letterSize}
			>{china.monogram}</text
		>
	{:else}
		<!-- Until the letter is measured, such as on the server: about half of Lexend's capital height. -->
		<text class="monogram" text-anchor="middle" y={0.35 * letterSize}>{china.monogram}</text>
	{/if}
</g>

<style>
	.china {
		--paint: var(--brand-salmon);
	}
	.china.glazed {
		--paint: #fff;
	}
	.glaze {
		fill: var(--brand-salmon);
	}
	.line {
		fill: none;
		stroke: var(--paint);
		stroke-linecap: round;
	}
	circle.line {
		stroke-linecap: butt;
	}
	.shape,
	.monogram {
		fill: var(--paint);
	}
	.monogram {
		font: 700 40px var(--font-display);
		/* The heading or button around a plate has its own spacing, which would push the letter aside. */
		letter-spacing: 0;
	}
</style>
