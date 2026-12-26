<!--
@component
The tabby watches the pointer, blinks and pounces when it comes close. With reduced
motion she keeps both paws on the table and watches the dish.
-->
<script lang="ts">
	import { quadInOut } from 'svelte/easing';
	import { prefersReducedMotion, Spring } from 'svelte/motion';
	import { trackCursorScale } from './cursors';
	import { createPlay, pawOffset, paws, stance, table, upReach } from './hero-cat-motion';

	const eyes = { x: 119, y: 73 };
	const rest = { x: 0, y: 7 };
	const clip = $props.id();
	let play = createPlay();
	let drawing: SVGSVGElement;
	let bounds: ReturnType<typeof measure> | undefined;
	let cursorScale = trackCursorScale();
	let unit = $state(0);
	let look = $state(rest);
	let strike = $state.raw(play.step(0));
	let other = $state.raw(play.other);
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
	const { extension, pull, shift, turn, lift, headX, headY, angle } = $derived(
		stance(strike, other)
	);
	const head = $derived(`translate(${headX} ${headY}) rotate(${angle} 119 113)`);
	const left = $derived(strike.paw === paws[0] ? strike : other);
	const right = $derived(strike.paw === paws[1] ? strike : other);
	function twitch(paw: typeof strike) {
		return (
			1.5 * (paw.pull + paw.extension - paw.recoil) +
			(13 * Math.max(0, paw.x - 20)) / 98 +
			(paw.over ? 8 * paw.extension : 0)
		);
	}
	// Only the tips lag behind. Both ears and the whisker roots stay attached to the face.
	const ears = Spring.of(() => ({ x: headX + angle, y: headY }), {
		stiffness: 0.17,
		damping: 0.37
	});
	const whiskers = Spring.of(
		() => ({ y: headY, tilt: angle, left: twitch(left), right: -twitch(right) }),
		{ stiffness: 0.24, damping: 0.31 }
	);
	const lag = $derived(
		awake ? Math.max(-12, Math.min(12, (ears.current.x - headX - angle) * 0.65)) : 0
	);
	const droop = $derived(awake ? Math.max(-4, Math.min(9, (ears.current.y - headY) * 0.5)) : 0);
	const leftEar = $derived(lag - droop * 0.6 - 5 * left.extension);
	const rightEar = $derived(lag + droop * 0.6 + 5 * right.extension);
	const flex = $derived(
		awake ? Math.max(-14, Math.min(14, (whiskers.current.y - headY) * 0.7)) : 0
	);
	const tilt = $derived(awake ? whiskers.current.tilt - angle : 0);
	const legs = $derived((left.catch === 'top' ? [right, left] : [left, right]).map(pose));
	const squash = $derived(Math.max(left.squash, right.squash));
	const mirror = 'translate(238 0) scale(-1 1)';
	const fraction = (value: number) => Math.max(0, Math.min(1, value));

	$effect(() => {
		const observer = new IntersectionObserver(([entry]) => (visible = entry.isIntersecting));
		observer.observe(drawing);
		hidden = document.hidden;
		const resize = new ResizeObserver(() => (bounds = undefined));
		resize.observe(drawing.closest('.hero')!);
		resize.observe(drawing);
		return () => {
			observer.disconnect();
			resize.disconnect();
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
		other = play.other;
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
	function pose(strike: typeof other) {
		const { over } = strike;
		const [dx, dy] = pawOffset(strike, unit);
		const x = paws[1] + strike.x + dx;
		const y = table + strike.y + dy;
		const side = strike.paw === paws[0] ? -1 : 1;
		const shoulderX = paws[1] + side * shift;
		const horizontal = x - shoulderX;
		const stretch = Math.max(0, (table - y) / upReach);
		const sideways = Math.max(0, x - paws[1] - 20) / 98;
		// A low, inward reach stays folded longer. Open into the familiar raised
		// silhouette over one paw width, independently of which side of the cloth she's on.
		const raised = fraction((table - y - 13 - Math.max(0, -horizontal) * 0.65) / 27);
		const blend = (low: number, high: number) => low + (high - low) * raised;
		const shoulderY = table - blend(4, 10 * stretch);
		const length = Math.hypot(horizontal, y - shoulderY);
		const direction = Math.atan2(y - shoulderY, horizontal);
		const transform = `translate(${shoulderX} ${shoulderY}) rotate(${(direction * 180) / Math.PI})`;
		const across = Math.cos(direction);
		const down = Math.sin(direction);
		const size = Math.min(1, length / 28);
		// Rotate the folded arm's control points with the wrist. The raised
		// shoulder follows her jaw instead, so blend in drawing coordinates.
		const point = (along: number, offset: number, highX: number, highY: number, shiftY = 0) => {
			const px = shoulderX + blend(along * across + offset * down, highX);
			const py = blend(shoulderY + along * down - offset * across + shiftY, highY);
			return `${px} ${py}`;
		};
		const inward = Math.max(0, -across);
		const outward = Math.max(0, across);
		const up = Math.max(0, -down);
		const below = Math.max(0, down);
		const fold = fraction(below - 1.4 * across);
		const elbow = 16 * size;
		const wrist = 13 * size;
		const bend = size * (10 * inward - 8 * up + 4 * outward);
		const back = elbow * fold;
		const start = size * (7 * up - 7 * fold - 13 * outward);
		// Close the shoulder as the foreleg lies horizontally under the chin.
		const tuck = fraction(inward * 1.6 - 2.5 * below);
		const open = size * (16 * inward - 11 * up - 14 * outward * down);
		const end = open + (start + size - open) * tuck;
		const crease =
			elbow - size * ((8 + 4 * strike.front) * outward ** 2 + 12 * inward * below * (1 - tuck));
		const hollow = 113 + headY + side * angle * 0.57 + 18 * stretch + 10 * sideways;
		const wristX = x + wrist * down;
		const wristY = y - wrist * across;
		const curveX = x - 0.4 * horizontal;
		const curveY = y - 0.4 * (y - shoulderY);
		const bowX = bend * down * (1 - raised);
		const bowY = bend * across * (1 - raised);
		const elbowStart = Math.min(0, start);

		// Keep the folded shoulder against the sloping jaw. Once the paw turns
		// inward and up, trace the elbow from the outside so the seam stays below the cloth.
		const edge = 2 * back - elbow;
		const base = -edge - 8 * size * outward * fraction(outward * 2 - up);
		const rootX = start * across + base * down;
		const jaw = 109 + headY + side * angle * 0.75 - rootX * 0.25;
		const gap = jaw - (shoulderY + start * down - base * across);
		const adjust = gap * fold * fraction(4 * size) * fraction(4 * down);
		const roll = up > 0 && inward > 0;
		const inner = (along: number, offset: number, dy = 0) => point(along, offset, -15, hollow, dy);
		const outer = (along: number, offset: number, dy = 0) => point(along, offset, 15, 125, dy);
		const tip = -size - (1 - fold) * Math.min(16, length);
		const inside = inner(Math.max(0, start), elbow);
		const outside = outer(end, -crease, adjust * tuck);
		const from = roll
			? inside
			: `${inner(start, base, adjust)}
			C${inner(start - back * inward * 0.8 - elbowStart * 0.4 * outward, -edge, adjust)}
			 ${inner(start - elbowStart * 0.45 - back, elbow)} ${inside}`;
		const to = roll
			? `${outside}
			C${outer(end - back * (0.9 + 0.2 * up), -crease)}
			 ${outer(tip - 1.2 * back, edge)} ${outer(tip, edge)}`
			: outside;
		const clearance = strike.front * fraction(1 + (y - table) / 10);
		return {
			x,
			y,
			over,
			clearance: Math.max(0, strike.y) + clearance * (28 + Math.max(0, dy)),
			length,
			pawId: strike.paw,
			extension: strike.extension,
			pressure: strike.pressure,
			pads: over ? 0 : fraction((-strike.wrist - 65) / 45),
			paw: `translate(${x} ${y}) rotate(${strike.wrist})`,
			width: 1 + (over ? 0.05 * strike.pressure : strike.extension * 0.1) + 0.09 * squash,
			height: 1 - 0.08 * strike.pressure - 0.1 * squash,
			stripes: `${transform} translate(${length * 0.6} ${blend(-5 - bend * 0.65, 1 - sideways * 9)})`,
			outline: `M${from}
				C${point(length * 0.34, elbow + bend * 0.55, -15 + 12 * across - 9 * down, hollow - 7)}
				 ${curveX + wrist * down + bowX} ${curveY - wrist * across - bowY - 10 * raised * sideways}
				 ${wristX} ${wristY}
				l${-2 * wrist * down} ${2 * wrist * across}
				C${curveX - (wrist + 9 * raised) * down + bowX} ${curveY + wrist * across - bowY}
				 ${point(end * 0.7 + length * 0.33, -elbow + bend * 0.55 - 9 * size * up, 21 + 18 * stretch, table - 33 * stretch)}
				 ${to}`
		};
	}

	function measure() {
		const box = drawing.getBoundingClientRect();
		const button = drawing.closest('.hero')!.querySelector('a')!;
		const scale = drawing.viewBox.baseVal.width / box.width;
		const clearance = (box.top - button.getBoundingClientRect().bottom - 6) * scale;
		// The browser paints the SVG at a whole device pixel, even for a fractional layout box.
		return {
			left: Math.round(box.left * devicePixelRatio) / devicePixelRatio,
			top: Math.round(box.top * devicePixelRatio) / devicePixelRatio,
			width: document.documentElement.clientWidth,
			height: Math.min(upReach, table + clearance - 22),
			scale
		};
	}

	function follow(event: PointerEvent) {
		const touch = event.pointerType === 'touch';
		if (!awake || (touch && event.type === 'pointermove')) return;
		const { left, top, width, height, scale } = (bounds ??= measure());
		const x = (event.clientX - left) * scale;
		const y = (event.clientY - top) * scale;
		unit = touch ? 0 : scale * cursorScale(event);
		const dx = x - eyes.x;
		const dy = y - eyes.y;
		const distance = Math.max(72, Math.hypot(dx, dy));
		look = { x: (dx / distance) * 7.5, y: (dy / distance) * 8 };
		lastMove = performance.now();
		// Keep the paw and its offset inside the viewport.
		const edge = 32 / scale;
		const safeX = Math.max(edge, Math.min(width - edge, event.clientX));
		const control =
			event.target instanceof Element &&
			event.target.closest('a,button,input,label,[role="button"]');
		if (!touch && (control || safeX !== event.clientX)) play.release(lastMove);
		else play.aim(x + (safeX - event.clientX) * scale, y, lastMove, touch, height);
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
		other = play.other;
		bounds = undefined;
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
	onfocus={wake}
	onscroll={restart}
	onresize={() => {
		cursorScale = trackCursorScale();
		restart();
	}}
/>
<svelte:document
	onpointerleave={(event) => {
		if (event.pointerType !== 'touch') restart();
	}}
	onvisibilitychange={() => (hidden = document.hidden)}
/>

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
		<clipPath id={clip}><rect x="-140" y="-96" width="520" height={table + 96} /></clipPath>
		{#each legs as leg (leg.pawId)}
			<clipPath id="{clip}-cloth-{leg.pawId}">
				<rect x="-140" y="-96" width="520" height={table + 96 + leg.clearance} />
			</clipPath>
		{/each}
	</defs>
	<g clip-path="url(#{clip})">
		<path
			fill="var(--fur)"
			transform="translate({shift} 0) rotate({turn} 119 113)"
			d="M54 140Q54 {94 - lift} 82 {90 - lift}H156Q185 {93 - lift} 184 140Z"
		/>
	</g>
	<g clip-path="url(#{clip})">
		<g transform={head}>
			<path
				fill="var(--fur)"
				d="M59 105Q43 96 48 73Q47 47 {53 + leftEar} {10 + droop}q1-7 9-1L95 37Q120 31 146 38L{181 +
					rightEar} {12 + droop}q8-6 7 5L184 75Q191 98 174 106Q119 128 59 105Z"
			/>
			<g stroke="none" fill="var(--soft)">
				<path
					d="M{60 + leftEar} {21 + droop}L83 40Q70 46 61 57Q58 40 {60 + leftEar} {21 +
						droop}ZM{180 + rightEar} {24 + droop}L157 41Q169 47 178 58Q180 41 {180 + rightEar} {24 +
						droop}Z"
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
			<g class="whiskers" stroke-width="3">
				<path
					transform="rotate({awake ? whiskers.current.left + tilt : 0} 85 99)"
					d="M83 94Q52 84 13 {79 + flex}M88 99Q46 94 9 {99 + flex}M85 104Q52 105 24 {118 + flex}"
				/>
				<path
					transform="rotate({awake ? whiskers.current.right + tilt : 0} 153 99)"
					d="M155 94Q190 83 225 {80 + flex}M151 99Q193 95 230 {100 +
						flex}M154 104Q186 105 214 {117 + flex}"
				/>
			</g>
		</g>
	</g>
	<!-- In the veil, cut the paw silhouette out of the pointer so the header can blur the real paw. -->
	<clipPath id="{clip}-below-header">
		<rect class="below-header" width="56" height="56" />
	</clipPath>
	<mask id="{clip}-pointer" class="occlusion" style="mask-type: alpha">
		<g clip-path="url(#{clip}-below-header)">
			<use href="#{clip}-legs" />
		</g>
	</mask>
</svg>
<svg
	class="forelegs"
	viewBox="0 0 240 140"
	fill="none"
	stroke="var(--ink)"
	stroke-width="4"
	stroke-linecap="round"
	stroke-linejoin="round"
	aria-hidden="true"
>
	<g id="{clip}-legs">
		{#each legs as leg (leg.pawId)}
			{#if leg.extension}
				<g
					transform={leg.pawId === paws[0] ? mirror : undefined}
					clip-path="url(#{clip}-cloth-{leg.pawId})"
				>
					{#if leg.over}
						<ellipse
							cx={leg.x}
							cy={leg.y + 13}
							rx="19"
							ry="5"
							stroke="none"
							fill="var(--ink)"
							opacity={0.2 * leg.pressure}
						/>
					{/if}
					<path d={leg.outline} fill="var(--fur)" />
					{#if leg.length > 35}
						<path
							transform={leg.stripes}
							stroke-width="4"
							stroke="var(--stripe)"
							d="M-5 11Q-8 7 -6 3M5 10Q2 6 4 4"
						/>
					{/if}
				</g>
			{/if}
		{/each}
		{#each legs as leg (leg.pawId)}
			{@const t = leg.extension}
			<g transform={leg.pawId === paws[0] ? mirror : undefined}>
				<g
					transform={t
						? leg.paw + ` scale(${leg.width} ${leg.height})`
						: `translate(${paws[1]} ${table + 1.5 * extension})`}
				>
					<path fill="#fff" d="M-19 3c-2-26 37-29 38-4q1 14-12 12-6 6-13 1-11 3-13-9Z" />
					<path d="M-7 12l-1-5m15 4-1-5" stroke-width="3" />
					<g opacity={leg.pads * Math.max(0, t * 2 - 1)} stroke="none" fill="#ff9e90">
						<path d="M-9 -5Q-10 -10 -4 -9Q0 -8 4 -9Q10 -10 9 -5Q8 -2 4 -2Q0 3 -4 -2Q-8 -2 -9 -5" />
						<circle cx="-12" cy="4" r="3" />
						<circle cy="7" r="3.5" />
						<circle cx="12" cy="3" r="3" />
					</g>
				</g>
			</g>
		{/each}
	</g>
</svg>

<style>
	.cat,
	.forelegs {
		overflow: visible;
		--ink: #26221f;
		--fur: var(--brand-salmon);
		--stripe: #d94a2f;
		--soft: #ffd3c8;
	}
	.whiskers {
		stroke: var(--foreground);
	}
	.cat {
		position: relative;
		z-index: 1;
	}
	.forelegs {
		position: absolute;
		inset: 0;
		z-index: 2;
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
