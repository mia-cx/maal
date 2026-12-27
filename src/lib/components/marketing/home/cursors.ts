import { on } from 'svelte/events';

import { nextTask } from '$lib/next-task';

type Position = Pick<PointerEvent, 'screenX' | 'screenY' | 'clientX' | 'clientY'>;

/** CSS pixels per native cursor pixel, independent of the cat's own scale. */
export function cursorScale(start: Position, end: Position) {
	const screen = Math.hypot(end.screenX - start.screenX, end.screenY - start.screenY);
	const page = Math.hypot(end.clientX - start.clientX, end.clientY - start.clientY);
	return screen && page ? page / screen : 1;
}

// Gecko uses both the intrinsic pixel size and hotspot of the selected cursor file.
// Use the vector at its nominal size there, even when zoom selects the 2x asset.
const gecko = typeof CSS !== 'undefined' && CSS.supports('-moz-appearance', 'none');

/** Measure page zoom without counting the browser frame or a docked sidebar. */
export function trackCursorScale() {
	let anchor: Position | undefined;
	let scale: number | undefined;
	return (event: PointerEvent) => {
		if (gecko) return 1 / devicePixelRatio;
		if (event.pointerType === 'touch') return 1;
		if (scale) return scale;
		const { screenX, screenY, clientX, clientY } = event;
		if (!anchor) anchor = { screenX, screenY, clientX, clientY };
		else if (Math.hypot(screenX - anchor.screenX, screenY - anchor.screenY) >= 4) {
			const measured = cursorScale(anchor, event);
			// Discard jumps from a window move outside the browser's 25–500% zoom range.
			if (measured >= 0.19 && measured <= 4.01) scale = measured;
			anchor = undefined;
		}
		return scale ?? 1 / devicePixelRatio;
	};
}

const poses = {
	arrow: ['3 2', 'auto'],
	point: ['9 2', 'pointer'],
	grab: ['14 14', 'grab'],
	grip: ['14 14', 'grabbing']
};
type Pose = keyof typeof poses;
const transitions = {
	point: ['5 2', '7 2', '9 2'],
	grab: ['6 6', '11 10', '14 14'],
	grip: ['14 14', '14 14', '14 14']
};

/** Draw the pointer between the cat and her paws throughout the hero. */
export function animateCursors(home: HTMLElement) {
	const sprite = home.querySelector<HTMLElement>('[data-cat-pointer]')!;
	const hero = home.querySelector<HTMLElement>('.hero')!;
	const header = home.querySelector('header')!;
	const fade = header.querySelector<HTMLElement>('.fade')!;
	const cat = hero.querySelector<HTMLElement>('div.cat')!;
	const mask = cat.querySelector<SVGMaskElement>('.occlusion')!;
	const silhouette = mask.querySelector('use')!;
	const belowHeader = cat.querySelector<SVGRectElement>('.below-header')!;
	sprite.style.setProperty('--paws', `url("#${mask.id}")`);
	const motion = matchMedia('(prefers-reduced-motion: no-preference)');
	const supportsImageSet = !gecko && CSS.supports('cursor', 'image-set(url("a") 1x) 0 0, auto');
	type Frame = { cursor: string; background: string };
	const frames = new Map<string, Frame[]>();
	const resting = new Map<string, Frame>();
	const images: HTMLImageElement[] = [];

	function cursor(name: string, hotspot: string, fallback: string) {
		const src = `/cursors/${name}`;
		const image = new Image();
		if (supportsImageSet) image.srcset = `${src}.svg 1x, ${src}@2x.svg 2x`;
		image.src = `${src}.svg`;
		images.push(image);
		const url = `url("${src}.svg")`;
		const asset = supportsImageSet ? `image-set(${url} 1x, url("${src}@2x.svg") 2x)` : url;
		const [x, y] = hotspot.split(' ').map(Number);
		return {
			cursor: `${asset} ${hotspot}, ${fallback}`,
			background: `${asset} ${28 - x}px ${28 - y}px / 28px 28px no-repeat`
		};
	}

	for (const [name, [hotspot, fallback]] of Object.entries(poses)) {
		const frame = cursor(name, hotspot, fallback);
		resting.set(name, frame);
	}
	// The browser styles the whole page again for these, so they get a task of their own.
	void nextTask().then(() => {
		for (const [name, frame] of resting) home.style.setProperty(`--${name}`, frame.cursor);
	});
	for (const [to, hotspots] of Object.entries(transitions)) {
		const from = to === 'grip' ? 'grab' : 'arrow';
		const sequence = hotspots.map((spot, i) => cursor(to + (i + 1), spot, 'auto'));
		sequence.unshift(resting.get(from)!);
		sequence.push(resting.get(to)!);
		frames.set(from + to, sequence);
		frames.set(to + from, sequence.toReversed());
	}

	// The hero starts at the top of the page and the dishes extend well past her reach.
	// Keep the pointer fixed in the viewport as the page scrolls under a still mouse.
	let bottom = 0;
	let frame = 0;
	let scale = trackCursorScale();
	let density = devicePixelRatio;
	let mouse: { x: number; y: number; size: number } | undefined;
	let ready = false;
	let veiledCat: { left: number; top: number; unit: number; header: number } | undefined;
	function paint() {
		const show = ready && mouse && mouse.y < bottom && !document.hidden;
		home.toggleAttribute('data-drawn', !!show);
		if (!show || !mouse) return;
		sprite.style.transform = `translate3d(${mouse.x}px, ${mouse.y}px, 0) scale(${mouse.size})`;
		if (!veiledCat) return;
		// Project the paws into the 56px pointer, keeping the part over the header clear.
		const x = 28 + (veiledCat.left - mouse.x) / mouse.size;
		const y = 28 + (veiledCat.top - mouse.y) / mouse.size;
		silhouette.setAttribute(
			'transform',
			`translate(${x} ${y}) scale(${veiledCat.unit / mouse.size})`
		);
		belowHeader.setAttribute(
			'y',
			String(Math.max(0, 28 + (veiledCat.header - mouse.y) / mouse.size))
		);
	}
	function measure() {
		bottom = hero.getBoundingClientRect().bottom;
		// Once even an outstretched paw could enter the veil, leave both paws below it.
		if (bottom > 0) {
			const box = cat.getBoundingClientRect();
			const edge = fade.getBoundingClientRect().bottom;
			veiledCat =
				edge > 0 && box.top - box.height / 2 < edge && box.bottom + box.height > 0
					? {
							left: box.left,
							top: box.top,
							unit: box.width / 240,
							header: header.getBoundingClientRect().bottom
						}
					: undefined;
			home.toggleAttribute('data-veiled', !!veiledCat);
		}
		paint();
	}
	function move(event: Event) {
		if (!(event instanceof PointerEvent)) return;
		mouse =
			(event.pointerType === 'mouse' || event.pointerType === 'pen') &&
			event.target instanceof Node &&
			home.contains(event.target)
				? { x: event.clientX, y: event.clientY, size: scale(event) }
				: undefined;
		paint();
	}
	function leave() {
		mouse = undefined;
		paint();
	}
	function loaded() {
		ready = images.every((image) => image.complete && image.naturalWidth);
		paint();
	}
	for (const image of images) image.onload = image.onerror = loaded;
	const observer = new ResizeObserver(measure);
	observer.observe(hero);
	observer.observe(header);
	const off = [
		on(window, 'pointerrawupdate', move),
		on(window, 'pointermove', move),
		on(window, 'pointerdown', move),
		on(window, 'pointercancel', leave),
		on(document, 'pointerleave', leave),
		on(window, 'blur', () => home.removeAttribute('data-drawn')),
		on(window, 'focus', paint),
		on(document, 'visibilitychange', paint),
		on(motion, 'change', measure),
		// Scroll-driven animations get their new transforms after the scroll event.
		on(window, 'scroll', () => {
			cancelAnimationFrame(frame);
			frame = requestAnimationFrame(measure);
		}),
		on(window, 'resize', () => {
			// A stationary mouse keeps its screen position as the page zooms underneath.
			if (mouse) {
				const ratio = density / devicePixelRatio;
				mouse.x *= ratio;
				mouse.y *= ratio;
				mouse.size *= ratio;
			}
			density = devicePixelRatio;
			scale = trackCursorScale();
			measure();
		})
	];
	let current: Pose = 'arrow';
	let animation: Animation | undefined;
	let drawn: Animation | undefined;
	sprite.style.setProperty('--sprite', resting.get('arrow')!.background);
	function change(next: Pose, target: Element) {
		if (next === current) return;
		const sequence = frames.get(current + next);
		current = next;
		sprite.style.setProperty('--sprite', resting.get(next)!.background);
		const interrupted = animation?.playState === 'running';
		animation?.cancel();
		drawn?.cancel();
		if (!sequence || interrupted || !motion.matches || !ready) return;
		animation = target.animate({ cursor: sequence.map((frame) => frame.cursor) }, 110);
		drawn = sprite.animate(
			sequence.map((frame) => ({ '--sprite': frame.background })),
			110
		);
	}

	function hover(event: PointerEvent) {
		if (event.pointerType === 'touch' || !(event.target instanceof Element)) return;
		if (
			event.target.closest(
				'input, textarea, :disabled, [aria-disabled="true"], [contenteditable="true"]'
			)
		)
			return;
		const pose = getComputedStyle(event.target).getPropertyValue('--pose').trim();
		if (pose === 'arrow' || pose === 'point' || pose === 'grab') change(pose, event.target);
	}
	const over = on(home, 'pointerover', (event) => {
		if (current !== 'grip' || !event.buttons) hover(event);
	});
	const down = on(home, 'pointerdown', (event) => {
		if (
			current === 'grab' &&
			event.button === 0 &&
			event.pointerType !== 'touch' &&
			event.target instanceof Element
		)
			change('grip', event.target);
	});
	const up = on(home, 'pointerup', (event) => {
		if (current === 'grip') hover(event);
	});
	return () => {
		for (const remove of off) remove();
		cancelAnimationFrame(frame);
		observer.disconnect();
		for (const image of images) image.onload = image.onerror = null;
		leave();
		over();
		down();
		up();
		animation?.cancel();
		drawn?.cancel();
	};
}
