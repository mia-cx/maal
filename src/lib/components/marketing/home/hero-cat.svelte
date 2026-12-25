<!--
@component
The coral tabby behind the table. Its eyes follow the pointer, and rest on the dish in front of it
when there is none. With reduced motion they stay there.
-->
<script lang="ts">
	/** Where the eyes sit in the drawing, and how far a pupil can travel inside its eye. */
	const eyes = { x: 119, y: 73 };
	const reach = { x: 7.5, y: 8 };
	const rest = { x: 0, y: 7 };

	let drawing: SVGSVGElement;
	let look = $state(rest);
	let frame = 0;

	const follow = ({ clientX, clientY }: PointerEvent) => {
		cancelAnimationFrame(frame);
		frame = requestAnimationFrame(() => {
			if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
			const box = drawing.getBoundingClientRect();
			if (box.bottom < 0) return;
			const scale = box.width / drawing.viewBox.baseVal.width;
			const dx = clientX - (box.left + eyes.x * scale);
			const dy = clientY - (box.top + eyes.y * scale);
			const distance = Math.hypot(dx, dy) || 1;
			// Close by, the eyes move a little. From about the cat's own width away, all the way.
			const strength = Math.min(1, distance / (box.width * 0.6));
			look = {
				x: (dx / distance) * reach.x * strength,
				y: (dy / distance) * reach.y * strength
			};
		});
	};
	const relax = () => {
		cancelAnimationFrame(frame);
		look = rest;
	};
</script>

<svelte:window onpointermove={follow} onpointerdown={follow} />
<svelte:document onpointerleave={relax} />

<svg
	bind:this={drawing}
	class="cat"
	viewBox="0 0 240 140"
	fill="none"
	stroke="var(--ink)"
	stroke-width="4"
	stroke-linecap="round"
	stroke-linejoin="round"
	aria-hidden="true"
>
	<path
		class="whiskers"
		stroke-width="3"
		d="M48 82L13 72M49 93L9 96M52 103L26 113M185 82L222 74M186 92L230 97M182 103L209 112"
	/>
	<path
		fill="var(--fur)"
		d="M59 124Q43 101 48 73Q47 47 53 10Q54 3 62 9L95 37Q120 31 146 38L181 12Q189 6 188 17L184 75Q191 100 175 124Z"
	/>
	<g stroke="none" fill="var(--soft)">
		<path d="M60 21L83 40Q70 46 61 57Q58 40 60 21ZM180 24L157 41Q169 47 178 58Q180 41 180 24Z" />
		<ellipse cx="119" cy="101" rx="25" ry="15" />
	</g>
	<path
		stroke="var(--stripe)"
		stroke-width="5"
		d="M119 41V55M105 42Q104 49 107 55M133 43Q134 49 131 55M56 73Q64 74 69 78M56 87Q63 87 68 89M179 73Q171 74 166 78M180 87Q173 87 168 89"
	/>
	<g fill="#fff" stroke-width="3">
		<ellipse cx="96" cy="73" rx="16" ry="19" transform="rotate(8 96 73)" />
		<ellipse cx="142" cy="72" rx="15" ry="19" />
	</g>
	<g class="pupils" fill="var(--ink)" stroke="none" style:--x="{look.x}px" style:--y="{look.y}px">
		<ellipse cx="96" cy="73" rx="7.5" ry="10" />
		<ellipse cx="142" cy="72" rx="7" ry="10" />
		<circle cx="98.5" cy="69" r="2.4" fill="#fff" />
		<circle cx="144.5" cy="68" r="2.4" fill="#fff" />
	</g>
	<path d="M114 94l6 5 6-6Z" fill="var(--ink)" stroke-width="2" />
	<path d="M108 103q7 6 12-4 5 10 12 3" stroke-width="2.8" />
	<g fill="#fff">
		<path
			d="M52 121c-2-26 37-29 38-4q1 14-12 12-6 6-13 1-11 3-13-9ZM149 119c-1-24 35-26 36 0q1 12-10 11-6 5-12 1-12 2-14-12Z"
		/>
		<path d="M64 130l-1-8m15 7-1-9m86 10-1-9m13 8-1-8" stroke-width="3" />
	</g>
</svg>

<style>
	.cat {
		--ink: #26221f;
		--fur: var(--brand-salmon);
		--stripe: #d94a2f;
		--soft: #ffd3c8;
	}
	.whiskers {
		stroke: var(--foreground);
	}
	.pupils {
		transform: translate(var(--x), var(--y));
	}
	@media (prefers-reduced-motion: no-preference) {
		.pupils {
			transition: transform 120ms ease-out;
		}
	}
</style>
