import { on } from 'svelte/events';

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
		return scale ?? 1;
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

/** Share each cursor frame and hotspot between the browser and the arrow under the cat’s paw. */
export function animateCursors(home: HTMLElement) {
	const sprite = home.querySelector<HTMLElement>('[data-cat-pointer]')!;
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
		home.style.setProperty(`--${name}`, frame.cursor);
	}
	for (const [to, hotspots] of Object.entries(transitions)) {
		const from = to === 'grip' ? 'grab' : 'arrow';
		const sequence = hotspots.map((spot, i) => cursor(to + (i + 1), spot, 'auto'));
		sequence.unshift(resting.get(from)!);
		sequence.push(resting.get(to)!);
		frames.set(from + to, sequence);
		frames.set(to + from, sequence.toReversed());
	}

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
		if (!sequence || interrupted || !motion.matches || !images.every((image) => image.complete))
			return;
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
		over();
		down();
		up();
		animation?.cancel();
		drawn?.cancel();
	};
}
