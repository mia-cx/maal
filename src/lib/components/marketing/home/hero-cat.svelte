<!--
@component
The tabby watches the pointer, blinks and pounces when it comes close. With reduced
motion she keeps both paws on the table and watches the dish.
-->
<script lang="ts">
	import { quadInOut } from 'svelte/easing';
	import { prefersReducedMotion } from 'svelte/motion';
	import { createPlay, pawOffset, paws, reach, table, upReach } from './hero-cat-motion';

	const eyes = { x: 119, y: 73 };
	const rest = { x: 0, y: 7 };
	const upper = 80;
	const forearm = 84;
	const clip = $props.id();
	let play = createPlay();
	let drawing: SVGSVGElement;
	let pointer: SVGForeignObjectElement;
	let unit = $state(0);
	let button: HTMLAnchorElement;
	let look = $state(rest);
	let strike = $state.raw(play.step(0));
	let underPaw = $state(false);
	let lids = $state(0);
	let frame = 0;
	let timer: ReturnType<typeof setTimeout>;
	let visible = $state(false);
	let hidden = $state(false);
	let lastMove = 0;
	let blinkAt = 0;
	let slow = false;
	let second = false;
	const awake = $derived(visible && !hidden && !prefersReducedMotion.current);
	const { extension, pull, recoil } = $derived(strike);
	const lean = $derived(extension - pull - recoil * 0.3);
	const side = $derived(strike.paw === paws[0] ? -1 : 1);
	const stretch = $derived(strike.over ? 0 : Math.max(0, -strike.y / upReach));
	const sideways = $derived(Math.max(0, strike.x - 26) / 128);
	const shift = $derived(23 * sideways);
	const lift = $derived(14 * stretch);
	const headX = $derived(side * (lean + shift - 16 * stretch));
	const headY = $derived(-2 + 3 * pull + (3 * extension * strike.y) / reach - recoil - lift);
	const angle = $derived(side * (lean * 2.5 - 6 * stretch + 6 * sideways));
	const leftEar = $derived(side === -1 ? -5 * extension : 0);
	const rightEar = $derived(side === 1 ? 5 * extension : 0);
	const joint = $derived(pose());
	const mirror = 'translate(238 0) scale(-1 1)';

	$effect(() => {
		button = drawing.closest('.hero')!.querySelector('a')!;
		const observer = new IntersectionObserver(([entry]) => (visible = entry.isIntersecting));
		observer.observe(drawing);
		hidden = document.hidden;
		const raw = (event: Event) => {
			if (event instanceof PointerEvent && event.pointerType !== 'touch' && awake) locate(event);
		};
		window.addEventListener('pointerrawupdate', raw);
		return () => {
			observer.disconnect();
			window.removeEventListener('pointerrawupdate', raw);
		};
	});

	function blink(sleepy: boolean) {
		blinkAt = performance.now();
		slow = sleepy;
		wake();
	}

	function wake() {
		if (awake && !frame) frame = requestAnimationFrame(tick);
	}

	function tick() {
		frame = 0;
		const now = performance.now();
		strike = play.step(now);
		underPaw = play.underPaw;
		if (play.sleepy && !blinkAt) blink(true);
		if (blinkAt) {
			const ms = now - blinkAt;
			const duration = slow ? 940 : 220;
			lids = quadInOut(
				Math.max(0, Math.min(1, ms / (slow ? 320 : 70), (duration - ms) / (slow ? 440 : 120)))
			);
			if (ms >= duration) {
				blinkAt = 0;
				second = !slow && !second && Math.random() < 0.2;
			}
		}
		if (play.moving || blinkAt) wake();
		else if (!strike.extension) {
			clearTimeout(timer);
			timer = setTimeout(
				() => blink(!second && performance.now() - lastMove > 3000 && Math.random() < 0.2),
				second ? 130 : 3000 + Math.random() * 4000
			);
		}
	}

	// Work on the right, then mirror the whole pose for the left paw.
	function pose() {
		const { over } = strike;
		const degrees = 180 / Math.PI;
		const [dx, dy] = pawOffset(strike, unit);
		const x = paws[1] + strike.x - dx;
		const y = table + strike.y - dy;
		// As she rises her shoulder comes out from behind the cloth. The two
		// folded bones turn into the plane of the drawing and the elbow opens.
		const shoulderX = (over ? 159 : 165) + shift;
		const shoulderY = over ? 92 : 120 - 25 * stretch;
		const span = Math.max(1, Math.hypot(x - shoulderX, y - shoulderY));
		const ratio = upper / (upper + forearm);
		const bend = Math.min(
			43,
			span * 0.65,
			Math.sqrt(Math.max(0, upper ** 2 - (span * ratio) ** 2))
		);
		const elbowX = over
			? shoulderX + 14 + (x - paws[1]) * 0.37
			: shoulderX + (x - shoulderX) * ratio + (bend * Math.max(0, shoulderY - y)) / span;
		const elbowY = over
			? 114
			: Math.min(
					101,
					shoulderY + (y - shoulderY) * ratio + (bend * Math.max(0, x - shoulderX)) / span
				);
		const projectedUpper = Math.hypot(elbowX - shoulderX, elbowY - shoulderY);
		const elbow = Math.atan2(elbowY - shoulderY, elbowX - shoulderX);
		const angle = Math.atan2(y - elbowY, x - elbowX);
		const length = Math.hypot(x - elbowX, y - elbowY);
		return {
			x,
			y,
			over,
			paw: `translate(${x} ${y}) rotate(${strike.wrist})`,
			arm: `translate(${shoulderX} ${shoulderY}) rotate(${elbow * degrees})`,
			upper: `M0 -10 Q${projectedUpper / 2} -18 ${projectedUpper} -15 A15 15 0 0 1 ${projectedUpper} 15 Q${projectedUpper / 2} 18 0 10`,
			leg: `translate(${elbowX} ${elbowY}) rotate(${angle * degrees})`,
			outline: `M0 -15 Q${length / 2} -16 ${length} -11 V11 Q${length / 2} 16 0 15 A15 15 0 0 1 0 -15Z`,
			length
		};
	}

	function locate({ clientX, clientY }: PointerEvent) {
		const box = drawing.getBoundingClientRect();
		const scale = drawing.viewBox.baseVal.width / box.width;
		const x = (clientX - box.left) * scale;
		const y = (clientY - box.top) * scale;
		pointer.setAttribute('transform', `translate(${x} ${y}) scale(${scale})`);
		return { x, y, scale, top: box.top };
	}

	function follow(event: PointerEvent) {
		const touch = event.pointerType === 'touch';
		if (!awake || (touch && event.type === 'pointermove')) return;
		const { x, y, scale, top } = locate(event);
		unit = touch ? 0 : scale;
		const dx = x - eyes.x;
		const dy = y - eyes.y;
		const distance = Math.max(72, Math.hypot(dx, dy));
		look = { x: (dx / distance) * 7.5, y: (dy / distance) * 8 };
		lastMove = performance.now();
		const clearance = (top - button.getBoundingClientRect().bottom - 6) * scale;
		// Reserve the rotated paw and the offset that exposes the cursor tail.
		const edge = 32 / scale;
		const safeX = Math.max(
			edge,
			Math.min(document.documentElement.clientWidth - edge, event.clientX)
		);
		play.aim(
			x + (safeX - event.clientX) * scale,
			y,
			lastMove,
			touch,
			scale,
			Math.min(upReach, table + clearance - 22)
		);
		underPaw = play.underPaw;
		if (play.moving) {
			clearTimeout(timer);
			wake();
		}
	}

	function reset() {
		cancelAnimationFrame(frame);
		clearTimeout(timer);
		frame = 0;
		blinkAt = 0;
		lids = 0;
		play = createPlay();
		strike = play.step(0);
		underPaw = false;
		if (prefersReducedMotion.current) look = rest;
	}

	function restart() {
		reset();
		wake();
	}

	$effect(() => {
		if (awake) wake();
		return reset;
	});
</script>

<svelte:window
	onpointermove={follow}
	onpointerdown={follow}
	onblur={reset}
	onkeydown={restart}
	onfocus={wake}
	onscroll={restart}
	onresize={restart}
/>
<svelte:document
	onpointerleave={(event) => {
		if (event.pointerType !== 'touch') restart();
	}}
	onvisibilitychange={() => (hidden = document.hidden)}
/>

<svg
	data-under-paw={underPaw || undefined}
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
		<clipPath id={clip}><rect x="-140" y="-96" width="520" height={table + 96} /></clipPath>
		<clipPath id="{clip}-cloth"><rect x="-140" y={table} width="520" height="100" /></clipPath>
	</defs>
	<g clip-path="url(#{clip})">
		<path
			fill="var(--fur)"
			transform="translate({side * shift} 0) rotate({side *
				(4 * sideways - 2 * extension)} 119 113)"
			d="M54 140Q54 {94 - lift} 82 {90 - lift}H156Q185 {93 - lift} 184 140Z"
		/>
	</g>
	{#snippet arm()}
		<g id="{clip}-arm" transform={strike.paw === paws[0] ? mirror : undefined}>
			{#if joint.over}
				<ellipse
					cx={joint.x}
					cy={joint.y + 13}
					rx="19"
					ry="5"
					stroke="none"
					fill="var(--ink)"
					opacity={0.2 * strike.pressure}
				/>
			{/if}
			<g stroke-linecap="butt" fill="var(--fur)" opacity={Math.min(1, extension * 4)}>
				<!-- Ink the outside of the joint, leaving no seam across the bend. -->
				{#each [8, 0] as width (width)}
					<path d={joint.upper} transform={joint.arm} stroke-width={width} />
					<path d={joint.outline} transform={joint.leg} stroke-width={width} />
				{/each}
				<path
					transform="{joint.leg} scale({joint.length / 64} 1)"
					fill="none"
					stroke-width="4"
					stroke="var(--stripe)"
					stroke-linecap="round"
					d="M16 11Q13 4 15 0M25 10Q23 5 24 2"
				/>
			</g>
		</g>
	{/snippet}
	{#if extension && joint.over}
		<g clip-path={underPaw ? `url(#${clip})` : undefined}>
			{@render arm()}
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
			{#if lids}
				<g clip-path="url(#{clip}-eyes)" stroke-width="3" fill="var(--fur)">
					{#each [96, 142] as cx (cx)}
						<g transform="translate({cx} {cx === 96 ? 73 : 72})">
							<path transform="translate(0 {31 * (lids - 1)})" d="M-21 -31H21V9Q0 -5 -21 9Z" />
							<path transform="translate(0 {22 * (1 - lids)})" d="M-21 31H21V9Q0 -5 -21 9Z" />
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
	<foreignObject bind:this={pointer} class="cursor" x="-28" y="-28" width="56" height="56">
		<div data-cat-pointer></div>
	</foreignObject>
	{#if extension && !joint.over}
		<g clip-path="url(#{clip})">{@render arm()}</g>
	{:else if extension && underPaw}
		<use href="#{clip}-arm" clip-path="url(#{clip}-cloth)" />
	{/if}
	{#each paws as paw (paw)}
		{@const t = strike.paw === paw ? extension : 0}
		<g transform={paw === paws[0] ? mirror : undefined}>
			<g
				transform={t
					? joint.paw +
						` scale(${1 + (joint.over ? 0.05 * strike.pressure : t * 0.1)} ${1 - 0.08 * strike.pressure})`
					: `translate(${paws[1]} ${table + 1.5 * extension})`}
			>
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
	.cursor {
		display: var(--draw-pointer, none);
	}
	[data-cat-pointer] {
		width: 100%;
		height: 100%;
		background: var(--sprite);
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
