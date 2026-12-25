<!--
@component
Sketches a line under the text it sits in, the way a pen would: right, back, and a short way right
again. The path is built for the measured width, so the pen keeps its thickness under any text.
It draws itself when it appears. The parent needs `position: relative`.
-->
<script lang="ts">
	/** A different `seed` gives a slightly different hand. */
	let { seed = 0 }: { seed?: number } = $props();

	/** The browser hands this over after its own layout. `clientWidth` would force one during loading. */
	let box = $state.raw<DOMRectReadOnly>();
	const width = $derived(Math.round(box?.width ?? 0));
	const height = $derived(Math.round(box?.height ?? 0));

	/** A fixed number from -1 to 1, so the same line always looks the same. */
	const wobble = (index: number): number => Math.sin((seed + 1) * 12.9898 + index * 78.233);

	const path = $derived.by(() => {
		const x = (part: number, index: number) => ((part + wobble(index) * 0.02) * width).toFixed(1);
		const y = (part: number, index: number) => ((part + wobble(index) * 0.06) * height).toFixed(1);
		return [
			`M0 ${y(0.42, 0)}`,
			`Q${x(0.42, 1)} ${y(0.02, 2)} ${width} ${y(0.3, 3)}`,
			`Q${x(0.5, 4)} ${y(0.34, 5)} ${x(0.1, 6)} ${y(0.72, 7)}`,
			`Q${x(0.4, 8)} ${y(0.6, 9)} ${x(0.76, 10)} ${y(0.88, 11)}`
		].join('');
	});
	/** Longer lines take longer, because the hand moves at one speed. */
	const duration = $derived(Math.round(300 + width * 0.35));
</script>

<span class="line" bind:contentRect={box} aria-hidden="true">
	{#if width > 0}
		<svg {width} {height} viewBox="0 0 {width} {height}" style:--duration="{duration}ms">
			<path d={path} pathLength="1" />
		</svg>
	{/if}
</span>

<style>
	.line {
		position: absolute;
		top: 100%;
		right: 0;
		left: 0;
		height: 0.3em;
		pointer-events: none;
	}
	svg {
		display: block;
		overflow: visible;
	}
	path {
		fill: none;
		stroke: var(--brand-salmon);
		/* The same pen under every line, however large its text is. */
		stroke-width: clamp(4px, 0.42vw, 8px);
		stroke-linecap: round;
		stroke-linejoin: round;
	}
	@media (prefers-reduced-motion: no-preference) {
		path {
			stroke-dasharray: 1;
			animation: sketch var(--duration) cubic-bezier(0.4, 0.1, 0.4, 1) backwards;
		}
	}
	@keyframes sketch {
		from {
			stroke-dashoffset: 1;
		}
	}
</style>
