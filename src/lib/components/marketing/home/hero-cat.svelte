<!--
@component
The tabby watches the pointer and bats once when it comes close. With reduced motion she
keeps both paws on the table and watches the dish.
-->
<script lang="ts">
	import { cubicInOut, quadInOut } from 'svelte/easing';
	import { prefersReducedMotion, Tween } from 'svelte/motion';

	const eyes = { x: 119, y: 73 };
	const rest = { x: 0, y: 7 };
	const paws = [71, 167];
	// Round the cloth edge (140 - 9% of 240) up so no background shows under her chin.
	const table = 119;
	const upper = 32;
	const forearm = 50;
	const radius = 73;
	const clip = $props.id();
	const extension = new Tween(0);

	let drawing: SVGSVGElement;
	let look = $state(rest);
	let strike = $state({ paw: 0, x: 0, y: 0 });
	let nearby = false;
	let frame = 0;

	// Solve the triangle from shoulder to wrist in the right paw's coordinates.
	// Of the two possible elbows, take the one that points out and down.
	function pose(t: number) {
		const shoulder = { x: 153, y: 133 };
		const dx = paws[1] - shoulder.x + strike.x * t + 46 * t * (1 - t);
		const dy = table - shoulder.y + strike.y * t;
		const length = Math.min(upper + forearm - 4, Math.hypot(dx, dy));
		const angle = Math.atan2(dy, dx);
		const bend = Math.acos((upper ** 2 + length ** 2 - forearm ** 2) / (2 * upper * length));
		const x = shoulder.x + length * Math.cos(angle);
		const y = shoulder.y + length * Math.sin(angle);
		const elbowX = shoulder.x + upper * Math.cos(angle + bend);
		const elbowY = shoulder.y + upper * Math.sin(angle + bend);
		const degrees = 180 / Math.PI;
		return {
			arm: `translate(${shoulder.x} ${shoulder.y}) rotate(${(angle + bend) * degrees})`,
			leg: `translate(${elbowX} ${elbowY}) rotate(${Math.atan2(y - elbowY, x - elbowX) * degrees})`,
			paw: `translate(${x} ${y}) rotate(${(angle * degrees - 94) * t})`
		};
	}

	async function swat(x: number, y: number) {
		const paw = x < eyes.x ? paws[0] : paws[1];
		const dx = (x - paw) * (paw < eyes.x ? -1 : 1);
		const distance = Math.hypot(dx, Math.min(0, y - 51));
		if (distance > radius + 14 || y > table + 28) nearby = false;
		if (nearby || distance > radius || y > table + 12 || extension.current) return;
		nearby = true;
		// Lift over the edge even for a low target. Keep the wrist beside the cheek.
		strike = { paw, x: Math.max(23, dx), y: Math.min(-48, y - table) };
		await extension.set(1, { duration: 100, easing: quadInOut });
		await extension.set(0, { duration: 220, easing: cubicInOut });
	}

	const follow = ({ clientX, clientY, pointerType, type }: PointerEvent) => {
		if (prefersReducedMotion.current || (pointerType === 'touch' && type === 'pointermove')) return;
		cancelAnimationFrame(frame);
		frame = requestAnimationFrame(() => {
			const box = drawing.getBoundingClientRect();
			if (box.bottom < 0 || box.top > innerHeight) return;
			const scale = drawing.viewBox.baseVal.width / box.width;
			const x = (clientX - box.left) * scale;
			const y = (clientY - box.top) * scale;
			const dx = x - eyes.x;
			const dy = y - eyes.y;
			const distance = Math.max(144, Math.hypot(dx, dy));
			look = { x: (dx / distance) * 7.5, y: (dy / distance) * 8 };
			void swat(x, y);
		});
	};
	const relax = () => {
		nearby = false;
		cancelAnimationFrame(frame);
		look = rest;
	};

	$effect(() => {
		if (prefersReducedMotion.current) {
			relax();
			void extension.set(0, { duration: 0 });
		}
		return () => cancelAnimationFrame(frame);
	});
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
		clip-path="url(#{clip})"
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
		d="M119 41V55M105 42Q104 49 107 55M133 43Q134 49 131 55M56 67Q64 68 69 72M56 78Q63 78 68 80M179 67Q171 68 166 72M180 78Q173 78 168 80"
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
	<path
		class="whiskers"
		stroke-width="3"
		d="M83 94Q52 84 13 79M88 99Q46 94 9 99M85 104Q52 105 24 118M155 94Q190 83 225 80M151 99Q193 95 230 100M154 104Q186 105 214 117"
	/>
	<defs>
		<clipPath id={clip}><rect x="-40" y="-20" width="320" height={table + 20} /></clipPath>
		<path id="{clip}-upper" d="M0 -10 Q16 -18 32 -15 A15 15 0 0 1 32 15 Q15 18 0 10Z" />
		<path id="{clip}-fore" d="M0 -15 Q16 -17 50 -11 L50 11 Q18 16 0 15 A15 15 0 0 1 0 -15Z" />
	</defs>
	{#each paws as paw (paw)}
		{@const t = strike.paw === paw ? extension.current : 0}
		{@const joint = pose(t)}
		<g transform={paw < eyes.x ? 'translate(238 0) scale(-1 1)' : undefined}>
			{#if t}
				<g clip-path="url(#{clip})" fill="var(--fur)" stroke-width="8">
					<use href="#{clip}-upper" transform={joint.arm} />
					<use href="#{clip}-fore" transform={joint.leg} />
					<g stroke="none">
						<use href="#{clip}-upper" transform={joint.arm} />
						<use href="#{clip}-fore" transform={joint.leg} />
					</g>
					<path
						transform={joint.leg}
						fill="none"
						stroke-width="4"
						stroke="var(--stripe)"
						d="M16 11Q13 4 15 0M25 10Q23 5 24 2"
					/>
				</g>
			{/if}
			<g transform={joint.paw}>
				<path fill="#fff" d="M-19 3c-2-26 37-29 38-4q1 14-12 12-6 6-13 1-11 3-13-9Z" />
				<path d="M-7 12l-1-5m15 4-1-5" stroke-width="3" />
				<g opacity={Math.max(0, t * 2 - 1)} stroke="none" fill="#ff9e90">
					<path d="M-9 -5Q-10 -10 -4 -9Q0 -8 4 -9Q10 -10 9 -5Q8 -2 4 -2Q0 3 -4 -2Q-8 -2 -9 -5" />
					<circle cx="-12" cy="4" r="3" />
					<circle cy="7" r="3.5" />
					<circle cx="12" cy="3" r="3" />
				</g>
			</g>
		</g>
	{/each}
</svg>

<style>
	.cat {
		overflow: visible;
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
