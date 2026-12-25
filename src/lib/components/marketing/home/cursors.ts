import { on } from 'svelte/events';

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

/** Change the browser's cursor in place. The OS handles every pixel of pointer movement. */
export function animateCursors(home: HTMLElement) {
	const motion = matchMedia('(prefers-reduced-motion: no-preference)');
	const supportsImageSet = CSS.supports('cursor', 'image-set(url("a") 1x) 0 0, auto');
	const frames = new Map<string, string[]>();
	const images: HTMLImageElement[] = [];

	function cursor(name: string, hotspot: string, fallback: string) {
		const src = `/cursors/${name}`;
		const image = new Image();
		if (supportsImageSet) image.srcset = `${src}.svg 1x, ${src}@2x.svg 2x`;
		image.src = `${src}.svg`;
		images.push(image);
		const url = `url("${src}.svg")`;
		return `${supportsImageSet ? `image-set(${url} 1x, url("${src}@2x.svg") 2x)` : url} ${hotspot}, ${fallback}`;
	}

	for (const [name, [hotspot, fallback]] of Object.entries(poses)) {
		home.style.setProperty(`--${name}`, cursor(name, hotspot, fallback));
	}
	for (const [to, hotspots] of Object.entries(transitions)) {
		const from = to === 'grip' ? 'grab' : 'arrow';
		const sequence = hotspots.map((spot, i) => cursor(to + (i + 1), spot, 'auto'));
		sequence.unshift(home.style.getPropertyValue(`--${from}`));
		sequence.push(home.style.getPropertyValue(`--${to}`));
		frames.set(from + to, sequence);
		frames.set(to + from, sequence.toReversed());
	}

	let current: Pose = 'arrow';
	let animation: Animation | undefined;
	function change(next: Pose, target: Element) {
		if (next === current) return;
		const sequence = frames.get(current + next);
		current = next;
		const interrupted = animation?.playState === 'running';
		animation?.cancel();
		if (!sequence || interrupted || !motion.matches || !images.every((image) => image.complete))
			return;
		animation = target.animate({ cursor: sequence }, 110);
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
	};
}
