<!--
@component
The tabby watches the pointer, blinks and bats once when it comes close. With reduced
motion she keeps both paws on the table and watches the dish.
-->
<script lang="ts">
	import { getAbortSignal } from 'svelte';
	import { cubicInOut, quadInOut } from 'svelte/easing';
	import { prefersReducedMotion, Tween } from 'svelte/motion';

	const eyes = { x: 119, y: 73 };
	const rest = { x: 0, y: 7 };
	const paws = [71, 167];
	// Round the cloth edge (140 - 9% of 240) up so no background shows under her chin.
	const table = 119;
	const upper = 32;
	const forearm = 64;
	const reach = 56;
	const radius = reach + 9;
	const clip = $props.id();
	const elapsed = new Tween(0);
	const duration = 450;
	const lids = new Tween(0, { easing: quadInOut });

	let drawing: SVGSVGElement;
	let look = $state(rest);
	let strike = $state({ paw: 0, x: 0, y: 0 });
	let nearby = false;
	let frame = 0;
	let visible = $state(false);
	let hidden = $state(false);
	let lastMove = 0;
	const swatting = $derived(elapsed.target > 0);
	// All parts share one clock. The head leads the paw and settles just after it.
	const phase = (from: number, to: number) =>
		Math.min(1, Math.max(0, (elapsed.current - from) / (to - from)));
	const pull = $derived(quadInOut(phase(0, 80)) - quadInOut(phase(80, 175)));
	const extension = $derived(quadInOut(phase(80, 180)) - cubicInOut(phase(180, 400)));
	const recoil = $derived(quadInOut(phase(255, 350)) - quadInOut(phase(350, duration)));
	const lean = $derived(extension - pull - recoil * 0.3);
	const side = $derived(strike.paw === paws[0] ? -1 : 1);
	const headX = $derived(side * lean * (strike.x / reach + 1));
	const headY = $derived(-2 + 3 * pull + (3 * extension * strike.y) / reach - recoil);
	const angle = $derived(side * lean * 2.5);
	const leftEar = $derived(side === -1 ? -5 * extension : 0);
	const rightEar = $derived(side === 1 ? 5 * extension : 0);
	const joint = $derived(pose(extension));
	const mirror = 'translate(238 0) scale(-1 1)';

	$effect(() => {
		const observer = new IntersectionObserver(([entry]) => (visible = entry.isIntersecting));
		observer.observe(drawing);
		hidden = document.hidden;
		return () => observer.disconnect();
	});

	$effect(() => {
		if (!visible || hidden || swatting || prefersReducedMotion.current) return;
		const signal = getAbortSignal();
		let timer: ReturnType<typeof setTimeout>;
		async function blink(second = false) {
			const slow = !second && performance.now() - lastMove > 3000 && Math.random() < 0.2;
			await lids.set(1, { duration: slow ? 320 : 70 });
			if (signal.aborted) return;
			await lids.set(0, { delay: slow ? 180 : 30, duration: slow ? 440 : 120 });
			if (signal.aborted) return;
			if (!second && !slow && Math.random() < 0.2) timer = setTimeout(() => blink(true), 130);
			else schedule();
		}
		function schedule() {
			timer = setTimeout(blink, 3000 + Math.random() * 4000);
		}
		schedule();
		return () => {
			clearTimeout(timer);
			void lids.set(0, { duration: 0 });
		};
	});

	// Work on the right, then mirror the whole pose for the left paw.
	function pose(t: number) {
		const over = strike.y > 0;
		const arc = t * (1 - t);
		const x = paws[1] + strike.x * t + (over ? 14 : 38) * arc;
		const y = table + strike.y * t - (over ? 72 : 32) * arc;
		const degrees = 180 / Math.PI;
		const tilt = Math.atan2(-strike.x, strike.y) * degrees;
		// Keep the elbow at the lip of the table. The upper arm pivots at
		// the shoulder and the forearm foreshortens as it turns towards us.
		const shoulderX = over ? 159 : paws[1];
		const shoulderY = over ? 92 : table + upper - 2 - 21 * t;
		const bend = over
			? Math.atan2(25, 16 + (x - paws[1]) / 3)
			: Math.atan2(24 * t + (x - paws[1]) / 2, 19) - Math.PI / 2;
		const projectedUpper = over ? 26 : upper;
		const elbowX = shoulderX + projectedUpper * Math.cos(bend);
		const elbowY = shoulderY + projectedUpper * Math.sin(bend);
		const angle = Math.atan2(y - elbowY, x - elbowX);
		const length = Math.hypot(x - elbowX, y - elbowY);
		return {
			x,
			y,
			over,
			paw: `translate(${x} ${y}) rotate(${tilt * t})`,
			arm: `translate(${shoulderX} ${shoulderY}) rotate(${bend * degrees}) scale(${projectedUpper / upper} 1)`,
			leg: `translate(${elbowX} ${elbowY}) rotate(${angle * degrees})`,
			outline: `M0 -15 Q${length / 2} -16 ${length} -11 V11 Q${length / 2} 16 0 15 A15 15 0 0 1 0 -15Z`,
			length
		};
	}

	async function swat(x: number, y: number) {
		const paw = x < eyes.x ? paws[0] : paws[1];
		const dx = (x - paw) * (paw < eyes.x ? -1 : 1);
		const dy = y - table;
		const distance = Math.hypot(dx, dy);
		if (distance > radius + 14) nearby = false;
		if (nearby || distance > radius || swatting) return;
		nearby = true;
		const scale = reach / Math.max(distance, reach);
		strike = { paw, x: dx * scale, y: dy * scale };
		await elapsed.set(duration, { duration });
		void elapsed.set(0, { duration: 0 });
	}

	const follow = ({ clientX, clientY, pointerType, type }: PointerEvent) => {
		if (prefersReducedMotion.current || (pointerType === 'touch' && type === 'pointermove')) return;
		lastMove = performance.now();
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
			void elapsed.set(0, { duration: 0 });
		}
		return () => cancelAnimationFrame(frame);
	});
</script>

<svelte:window onpointermove={follow} onpointerdown={follow} />
<svelte:document onpointerleave={relax} onvisibilitychange={() => (hidden = document.hidden)} />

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
	<defs>
		<clipPath id="{clip}-eyes">
			<ellipse cx="96" cy="73" rx="18.25" ry="21.25" transform="rotate(8 96 73)" />
			<ellipse cx="142" cy="72" rx="17.25" ry="21.25" />
		</clipPath>
		<clipPath id={clip}><rect x="-40" y="-20" width="320" height={table + 20} /></clipPath>
		<path id="{clip}-upper" d="M0 -10 Q16 -18 32 -15 A15 15 0 0 1 32 15 Q15 18 0 10" />
	</defs>
	<g clip-path="url(#{clip})">
		<path
			fill="var(--fur)"
			transform="rotate({-side * 2 * extension} 119 113)"
			d="M54 132Q54 94 82 90H156Q185 93 184 132Z"
		/>
	</g>
	{#if extension}
		<g transform={strike.paw === paws[0] ? mirror : undefined}>
			{#if joint.over}
				<ellipse
					cx={joint.x}
					cy={joint.y + 13}
					rx="19"
					ry="5"
					stroke="none"
					fill="var(--ink)"
					opacity={0.18 * extension ** 4}
				/>
			{/if}
			<g
				clip-path={joint.over ? undefined : `url(#${clip})`}
				fill="var(--fur)"
				opacity={Math.min(1, extension * 4)}
			>
				<!-- Ink the outside of the joint, leaving no seam across the bend. -->
				{#each [8, 0] as width (width)}
					<use href="#{clip}-upper" transform={joint.arm} stroke-width={width} />
					<path d={joint.outline} transform={joint.leg} stroke-width={width} />
				{/each}
				<path
					transform="{joint.leg} scale({joint.length / forearm} 1)"
					fill="none"
					stroke-width="4"
					stroke="var(--stripe)"
					d="M16 11Q13 4 15 0M25 10Q23 5 24 2"
				/>
			</g>
		</g>
	{/if}
	<g clip-path="url(#{clip})">
		<g transform="translate({headX} {headY}) rotate({angle} 119 113)">
			<path
				fill="var(--fur)"
				d="M59 105Q43 96 48 73Q47 47 {53 + leftEar} 10q1-7 9-1L95 37Q120 31 146 38L{181 +
					rightEar} 12q8-6 7 5L184 75Q191 98 174 106Q119 128 59 105Z"
			/>
			<g stroke="none" fill="var(--soft)">
				<path
					d="M{60 + leftEar} 21L83 40Q70 46 61 57Q58 40 {60 + leftEar} 21ZM{180 +
						rightEar} 24L157 41Q169 47 178 58Q180 41 {180 + rightEar} 24Z"
				/>
				<ellipse cx="119" cy="100" rx="25" ry="14" />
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
			<g
				class="pupils"
				fill="var(--ink)"
				stroke="none"
				style:--x="{look.x}px"
				style:--y="{look.y}px"
			>
				<ellipse cx="96" cy="73" rx={7.5 + 2 * pull} ry={10 + pull} />
				<ellipse cx="142" cy="72" rx={7 + 2 * pull} ry={10 + pull} />
				<circle cx="98.5" cy="69" r="2.4" fill="#fff" />
				<circle cx="144.5" cy="68" r="2.4" fill="#fff" />
			</g>
			{#if lids.current}
				<g clip-path="url(#{clip}-eyes)" stroke-width="3" fill="var(--fur)">
					{#each [96, 142] as cx (cx)}
						<g transform="translate({cx} {cx === 96 ? 73 : 72})">
							<path
								transform="translate(0 {31 * (lids.current - 1)})"
								d="M-21 -31H21V9Q0 -5 -21 9Z"
							/>
							<path
								transform="translate(0 {22 * (1 - lids.current)})"
								d="M-21 31H21V9Q0 -5 -21 9Z"
							/>
						</g>
					{/each}
				</g>
			{/if}
			<path d="M114 94l6 5 6-6Z" fill="var(--ink)" stroke-width="2" />
			<path d="M108 103q7 6 12-4 5 10 12 3" stroke-width="2.8" />
			<path
				class="whiskers"
				transform="rotate({-side * 1.5 * (pull + extension - recoil)} 119 99)"
				stroke-width="3"
				d="M83 94Q52 84 13 79M88 99Q46 94 9 99M85 104Q52 105 24 118M155 94Q190 83 225 80M151 99Q193 95 230 100M154 104Q186 105 214 117"
			/>
		</g>
	</g>
	{#each paws as paw (paw)}
		{@const t = strike.paw === paw ? extension : 0}
		<g transform={paw === paws[0] ? mirror : undefined}>
			<g transform={t ? joint.paw : `translate(${paws[1]} ${table + 1.5 * extension})`}>
				<path fill="#fff" d="M-19 3c-2-26 37-29 38-4q1 14-12 12-6 6-13 1-11 3-13-9Z" />
				<path d="M-7 12l-1-5m15 4-1-5" stroke-width="3" />
				<g opacity={joint.over ? 0 : Math.max(0, t * 2 - 1)} stroke="none" fill="#ff9e90">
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
