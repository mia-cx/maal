<script lang="ts">
	import type { Dish } from './dish';

	/**
	 * A dish seen from above, cut from flat shapes. Draws inside a radius of 32 around 0,0 of the
	 * parent SVG. Each `cut` shape keeps a plate-white edge, so salmon only ever touches white.
	 */
	let { dish }: { dish: Dish } = $props();
</script>

{#snippet leaf(x: number, y: number, turn: number, tone = 'leaf', size = 1)}
	<path
		class="cut {tone}"
		transform="translate({x} {y}) rotate({turn}) scale({size})"
		d="M0-13C8-7 8 6 0 13-8 6-8-7 0-13Z"
	/>
{/snippet}

<g class="dish">
	{#if dish === 'pasta'}
		<g class="strand corn">
			<path d="M-23 8a24 24 0 1 1 13 14" />
			<path d="M-15 8a16 16 0 1 1 10 8" />
			<path d="M-7 5a8 8 0 1 1 6 4" />
		</g>
		<circle class="cut tomato" cx="17" cy="-14" r="7" />
		<circle class="cut tomato" cx="-15" cy="-13" r="6" />
		<circle class="cut tomato" cx="7" cy="19" r="6.5" />
		{@render leaf(-1, -2, 40, 'leaf', 0.8)}
		{@render leaf(8, 3, -50, 'leaf', 0.65)}
	{:else if dish === 'soup'}
		<circle class="tomato" r="30" />
		<path class="strand cream" d="M-15 4c2-14 20-17 24-4 3 11-13 14-14 4-1-5 6-7 8-2" />
		<path class="cut crust" d="M8 31 31 27 24 5Z" />
		{@render leaf(-17, -15, -45, 'leaf', 0.6)}
	{:else if dish === 'bowl'}
		<path class="cut grain" d="M-3-30A30 30 0 0 0-3 30Z" />
		<g class="crumb"
			><circle cx="-19" cy="-8" r="1.6" /><circle cx="-11" cy="4" r="1.6" /><circle
				cx="-20"
				cy="10"
				r="1.6"
			/><circle cx="-9" cy="-17" r="1.6" /></g
		>
		<g class="cut leaf"
			><circle cx="9" cy="-20" r="7" /><circle cx="18" cy="-12" r="7" /><circle
				cx="7"
				cy="-9"
				r="7"
			/></g
		>
		<g class="cut crust" transform="rotate(24 14 12)"
			><rect x="1" y="2" width="24" height="7.5" rx="3.7" /><rect
				x="0"
				y="10"
				width="24"
				height="7.5"
				rx="3.7"
			/><rect x="1" y="18" width="19" height="7.5" rx="3.7" /></g
		>
		<circle class="cut tomato" cx="-4" cy="21" r="5" />
	{:else if dish === 'tacos'}
		{#each [[-9, -13, -14], [8, 3, 8], [-10, 20, -4]] as [x, y, turn] (y)}
			<g transform="translate({x} {y}) rotate({turn})">
				<g class="cut leaf"
					><circle cx="-11" cy="1" r="5.5" /><circle cx="-3" cy="3" r="5.5" /><circle
						cx="6"
						cy="3"
						r="5.5"
					/><circle cx="12" cy="1" r="5" /></g
				>
				<circle class="cut tomato" cx="1" cy="4" r="4.4" />
				<path class="cut corn" d="M-18 0a18 15 0 0 1 36 0Z" />
			</g>
		{/each}
	{:else if dish === 'fish'}
		{@render leaf(-13, -18, -70, 'leaf', 1)}
		{@render leaf(4, -21, -108, 'herb', 1)}
		{@render leaf(-20, -7, -40, 'herb', 0.7)}
		<path
			class="cut tomato"
			d="M-28 9C-25-7-6-14 13-9 25-6 30 0 28 6 25 16 10 21-6 21-19 21-30 17-28 9Z"
		/>
		<path class="strand cream thin" d="M-13-3c5 5 5 14 1 21M1-8c6 7 6 20 1 28M15-6c5 6 5 16 0 23" />
		<circle class="cut corn" cx="20" cy="-18" r="8" />
		<path class="strand cream hair" d="M20-24v12M14.8-21l10.4 6M14.8-15l10.4-6" />
	{:else if dish === 'salad'}
		{#each [0, 52, 104, 156, 208, 260, 312] as turn, index (turn)}
			<g transform="rotate({turn})">{@render leaf(0, -18, 12, index % 2 ? 'herb' : 'leaf', 1)}</g>
		{/each}
		{@render leaf(-3, 1, 70, 'herb', 0.9)}
		<circle class="cut tomato" cx="10" cy="-10" r="6" />
		<circle class="cut tomato" cx="-12" cy="9" r="6" />
		<circle class="cut beet" cx="12" cy="11" r="6.5" />
	{:else if dish === 'curry'}
		<path class="cut corn" d="M-8-30A30 30 0 1 1-24 18C-12 14-6 4-8-8-9-16-13-20-8-30Z" />
		<path
			class="cut grain"
			d="M-15-25C-25-19-31-8-29 4c1 7 4 9 9 7 8-3 11-11 10-19-1-7-1-20-5-17Z"
		/>
		<g class="cut crust"
			><circle cx="9" cy="-13" r="5" /><circle cx="18" cy="-2" r="5" /><circle
				cx="4"
				cy="2"
				r="5"
			/><circle cx="13" cy="13" r="5" /><circle cx="-4" cy="17" r="5" /></g
		>
		{@render leaf(4, -5, 60, 'leaf', 0.55)}
	{:else if dish === 'pizza'}
		<circle class="crust" r="31" />
		<circle class="corn" r="25.5" />
		<circle class="cut tomato" cx="-9" cy="-12" r="6.5" />
		<circle class="cut tomato" cx="12" cy="-7" r="6.5" />
		<circle class="cut tomato" cx="-11" cy="10" r="6.5" />
		<circle class="cut tomato" cx="8" cy="13" r="6.5" />
		{@render leaf(1, 0, 35, 'leaf', 0.6)}
		<path class="strand cream thin" d="M0-32v64M-28-16 28 16M-28 16l56-32" />
	{:else if dish === 'eggs'}
		<circle class="tomato" r="30" />
		<path
			class="egg"
			d="M-21-11c1-9 11-13 18-7 6 5 5 13-1 17-8 5-18 0-17-10ZM2 9C3 0 14-2 19 4c6 8 0 18-9 17C4 20 1 15 2 9Z"
		/>
		<circle class="corn" cx="-11" cy="-9" r="5" />
		<circle class="corn" cx="11" cy="11" r="5" />
		{@render leaf(14, -13, 45, 'leaf', 0.6)}
		{@render leaf(-14, 15, -35, 'leaf', 0.6)}
	{:else if dish === 'noodles'}
		<circle class="grain" r="30" />
		<g class="strand corn"
			><path d="M-24 6c7-9 13 9 21 0s13 8 21-1" /><path d="M-22 15c7-8 12 8 19 0s12 7 18-1" /><path
				d="M-23-3c7-8 11 7 18 0"
			/></g
		>
		<path class="cut nori" d="M4-29 20-24 15-8-1-13Z" />
		<ellipse class="egg" cx="-11" cy="-14" rx="9.5" ry="8" />
		<circle class="corn" cx="-11" cy="-14" r="4.2" />
		<g class="ringlet"
			><circle cx="16" cy="3" r="3" /><circle cx="3" cy="22" r="3" /><circle
				cx="22"
				cy="12"
				r="3"
			/></g
		>
	{:else if dish === 'roast'}
		<rect class="cut crust" x="-26" y="-14" width="17" height="13" rx="5" transform="rotate(-18)" />
		<rect class="cut corn" x="-7" y="-28" width="17" height="13" rx="5" transform="rotate(14)" />
		<path class="cut beet" d="M9-10 29-7 14 9Z" />
		<rect class="cut tomato" x="-14" y="8" width="24" height="9" rx="4.5" transform="rotate(20)" />
		<rect class="cut corn" x="-27" y="4" width="15" height="13" rx="5" />
		<rect class="cut crust" x="8" y="13" width="16" height="12" rx="5" transform="rotate(-12)" />
		{@render leaf(-1, -5, 70, 'leaf', 0.75)}
		{@render leaf(-6, 26, 85, 'herb', 0.55)}
	{:else if dish === 'burger'}
		<g class="cut corn"
			><rect x="8" y="-24" width="7" height="29" rx="2" transform="rotate(18 11 -9)" /><rect
				x="16"
				y="-19"
				width="7"
				height="29"
				rx="2"
				transform="rotate(8 19 -5)"
			/><rect x="21" y="-12" width="7" height="27" rx="2" transform="rotate(-8 24 1)" /></g
		>
		<g class="cut leaf"
			><circle cx="-25" cy="9" r="7" /><circle cx="-12" cy="24" r="7" /><circle
				cx="6"
				cy="20"
				r="7"
			/></g
		>
		<circle class="cut crust" cx="-9" cy="4" r="21" />
		<g class="egg"
			><ellipse cx="-16" cy="-4" rx="1.6" ry="2.6" transform="rotate(30 -16 -4)" /><ellipse
				cx="-6"
				cy="-7"
				rx="1.6"
				ry="2.6"
			/><ellipse cx="-11" cy="5" rx="1.6" ry="2.6" transform="rotate(-20 -11 5)" /><ellipse
				cx="0"
				cy="3"
				rx="1.6"
				ry="2.6"
				transform="rotate(25 0 3)"
			/></g
		>
	{:else if dish === 'toast'}
		<g transform="rotate(-14)">
			<path class="cut crust" d="M-28-18c0-9 26-9 26 0 2 3 1 7-1 8v25h-24V-10c-2-1-3-5-1-8Z" />
			<path class="herb" d="M-23-15c0-5 16-5 16 0v24h-16Z" />
			<path class="cut crust" d="M2-10c0-9 26-9 26 0 2 3 1 7-1 8v25H3V-2C1-3 0-7 2-10Z" />
			<path class="herb" d="M7-7c0-5 16-5 16 0v24H7Z" />
			<circle class="cut tomato" cx="-15" cy="-8" r="4.5" /><circle
				class="cut tomato"
				cx="-14"
				cy="4"
				r="4.5"
			/>
			<circle class="egg" cx="15" cy="4" r="6.5" /><circle class="corn" cx="15" cy="4" r="3.4" />
		</g>
	{:else}
		<circle class="cut crust" cx="6" cy="5" r="24" />
		<circle class="cut crust" cx="-4" cy="-3" r="24" />
		<circle class="corn" cx="-4" cy="-3" r="18" />
		<rect
			class="cut cream-block"
			x="-10"
			y="-9"
			width="12"
			height="12"
			rx="3"
			transform="rotate(12)"
		/>
		<g class="cut beet"
			><circle cx="15" cy="-15" r="5.5" /><circle cx="20" cy="-5" r="5" /><circle
				cx="-19"
				cy="17"
				r="5.5"
			/></g
		>
		{@render leaf(-10, 22, 60, 'leaf', 0.5)}
	{/if}
</g>

<style>
	.cut {
		stroke: var(--plate);
		stroke-width: 2.5;
		paint-order: stroke;
	}
	g.cut > * {
		stroke: var(--plate);
		stroke-width: 2.5;
		paint-order: stroke;
	}
	.leaf {
		fill: var(--food-leaf);
	}
	.herb {
		fill: var(--food-herb);
	}
	.corn {
		fill: var(--food-corn);
	}
	.crust {
		fill: var(--food-crust);
	}
	.beet {
		fill: var(--food-beet);
	}
	.grain {
		fill: var(--food-grain);
	}
	.nori {
		fill: var(--food-nori);
	}
	.tomato {
		fill: var(--brand-salmon);
	}
	.egg,
	.cream-block {
		fill: var(--plate);
	}
	.crumb {
		fill: var(--food-crust);
		opacity: 0.45;
	}
	.strand,
	.strand > path {
		fill: none;
		stroke-linecap: round;
		stroke-linejoin: round;
		stroke-width: 5;
	}
	.strand.corn {
		stroke: var(--food-corn);
	}
	.strand.cream {
		stroke: var(--plate);
		stroke-width: 4;
	}
	.strand.thin {
		stroke-width: 2.2;
	}
	.strand.hair {
		stroke-width: 1.1;
	}
	.ringlet {
		fill: none;
		stroke: var(--food-leaf);
		stroke-width: 2.2;
	}
</style>
