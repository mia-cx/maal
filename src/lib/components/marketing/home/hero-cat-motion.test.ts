import { expect, it } from 'vitest';
import { createPlay, pawOffset, stance } from './hero-cat-motion';

it('crosses the middle without moving her head faster than a one-paw swat', () => {
	type Point = [number, number];
	function peaks([x, y]: Point, [endX, endY]: Point, frames: number) {
		const cat = createPlay();
		let last = stance(cat.step(0), cat.other);
		const peak = { headX: 0, headY: 0, angle: 0, lift: 0 };
		for (let i = 0; i < 80 + frames * 2; i++) {
			const now = (i * 1000) / 60;
			const t = Math.max(0, 1 - Math.abs(i - 38 - frames) / frames);
			cat.aim(x + (endX - x) * t, y + (endY - y) * t, now);
			const next = stance(cat.step(now), cat.other);
			for (const axis of ['headX', 'headY', 'angle', 'lift'] as const) {
				peak[axis] = Math.max(peak[axis], Math.abs(next[axis] - last[axis]));
			}
			last = next;
		}
		return peak;
	}
	const swats: Point[] = [
		[254, 39],
		[167, -8],
		[264, 132]
	];
	const normal = swats.map((point) => peaks(point, point, 1));
	const paths: [Point, Point][] = [
		[
			[198, 145],
			[40, 145]
		],
		[
			[198, 101],
			[40, 101]
		],
		[
			[198, 5],
			[40, 5]
		],
		[
			[119, 145],
			[48, 0]
		]
	];
	for (const [start, end] of paths)
		for (const frames of [4, 36]) {
			const crossing = peaks(start, end, frames);
			for (const axis of ['headX', 'headY', 'angle', 'lift'] as const)
				expect(crossing[axis], axis).toBeLessThanOrEqual(Math.max(...normal.map((p) => p[axis])));
		}
});

it('uses only the near paw beside her ears and still covers both eyes for peekaboo', () => {
	for (const x of [82, 156]) {
		const cat = createPlay();
		cat.aim(x, 24, 0, true);
		for (let ms = 0; ms < 400; ms += 10) cat.step(ms);
		expect(cat.step(400)).toMatchObject({ paw: x < 119 ? 71 : 167, pressure: 1 });
		expect(cat.other.extension).toBe(0);
		cat.aim(119, 52, 410, true);
		for (let ms = 410; ms < 800; ms += 10) cat.step(ms);
		expect(cat.step(800).x).toBe(-25);
		expect(cat.other.x).toBe(-25);
	}
});

it('follows a falling pointer from the air to the table without putting the paw away', () => {
	const cat = createPlay();
	cat.aim(245, 50, 0);
	for (let ms = 0; ms < 400; ms += 10) cat.step(ms);
	for (let ms = 400; ms < 600; ms += 10) {
		cat.aim(240, Math.min(136, 119 + (ms - 400) / 5), ms);
		expect(cat.step(ms).extension).toBe(1);
	}
	expect(cat.step(600)).toMatchObject({ over: true, y: 17, pressure: 1 });
});

it('catches with both paws in the overlap and keeps the nearer paw down when the other lets go', () => {
	const cat = createPlay();
	cat.aim(124, 149, 0);
	for (let ms = 0; ms < 200; ms += 10) cat.step(ms);
	expect(cat.step(200).pressure).toBe(1);
	expect(cat.other.pressure).toBeLessThan(1);
	for (let ms = 210; ms < 350; ms += 10) cat.step(ms);
	const [offset] = pawOffset(cat.other, 1);
	expect(cat.other.paw - cat.other.x - offset).toBeCloseTo(117);
	expect(cat.other.wrist).toBe(0);
	expect(cat.other).toMatchObject({ paw: 71, pressure: 1 });
	expect(cat.step(350)).toMatchObject({ paw: 167, pressure: 1 });
	expect(cat.other.squash).toBeGreaterThan(0);
	cat.step(430);
	expect(cat.other.squash).toBe(0);
	expect(cat.moving).toBe(false);
	cat.aim(242, 130, 440);
	cat.step(440);
	expect(cat.step(500).pressure).toBe(1);
	expect(cat.other.extension).toBeLessThan(1);
	for (let ms = 510; ms < 950; ms += 10) cat.step(ms);
	expect(cat.other.extension).toBe(0);
	expect(cat.step(950)).toMatchObject({ paw: 167, pressure: 1 });
});

it('pins the pointer, lifts to catch it again, then waits where it escaped', () => {
	const cat = createPlay();
	cat.aim(185, 140, 0);
	for (let ms = 0; ms < 300; ms += 10) cat.step(ms);
	expect(cat.step(1000)).toMatchObject({ x: 18, y: 21, pressure: 1 });
	cat.aim(144, 140, 1000);
	expect(cat.step(1050)).toMatchObject({ x: 18, pressure: 1 });
	for (let ms = 1060; ms < 1140; ms += 10) cat.step(ms);
	expect(cat.step(1140).y).toBeLessThan(21);
	expect(cat.step(1300)).toMatchObject({ x: -23, y: 21, pressure: 1 });
	cat.aim(-200, 0, 1300);
	expect(cat.step(1500).pressure).toBe(1);
	cat.step(1560);
	expect(cat.step(1900).extension).toBe(0);
});

it('lets the other paw bat in the air as the first one leaves the table', () => {
	const cat = createPlay();
	cat.aim(185, 140, 0);
	for (let ms = 0; ms < 300; ms += 10) cat.step(ms);
	expect(cat.underPaw).toBe(true);
	cat.aim(43, 78, 300);
	for (let ms = 300; ms < 500; ms += 10) cat.step(ms);
	expect(cat.step(500)).toMatchObject({ paw: 71, over: false });
	expect(cat.other).toMatchObject({ paw: 167, pressure: 1 });
	for (let ms = 510; ms < 980; ms += 10) cat.step(ms);
	expect(cat.step(980)).toMatchObject({ paw: 71, over: false, extension: 1 });
	expect(cat.other.extension).toBe(0);
});

it('hovers short of the tip, bats at it, then loses interest until it moves', () => {
	const cat = createPlay();
	cat.aim(167, 69, 0);
	for (let ms = 0; ms < 500; ms += 10) cat.step(ms);
	expect(cat.step(500).y).toBeGreaterThan(-35);
	let tapped = false;
	for (let ms = 510; ms < 4200; ms += 10) {
		if (cat.step(ms).y === -50) tapped = true;
	}
	expect(tapped).toBe(true);
	expect(cat.moving).toBe(false);
	expect(cat.step(4200).extension).toBe(0);
	cat.aim(168, 70, 4300);
	expect(cat.moving).toBe(true);
});

it('holds a phone tap briefly without hiding a cursor', () => {
	const cat = createPlay();
	cat.aim(50, 142, 0, true);
	for (let ms = 0; ms < 700; ms += 10) cat.step(ms);
	expect(cat.step(700).pressure).toBe(1);
	expect(cat.underPaw).toBe(false);
	for (let ms = 710; ms < 1200; ms += 10) cat.step(ms);
	expect(cat.step(1200).extension).toBe(0);
	expect(cat.moving).toBe(false);
});

it('hops to a second tap immediately and gives it a fresh hold', () => {
	const cat = createPlay();
	cat.aim(185, 140, 0, true);
	for (let ms = 0; ms <= 400; ms += 10) cat.step(ms);
	expect(cat.step(410)).toMatchObject({ x: 18, pressure: 1 });
	cat.aim(160, 140, 420, true);
	expect(cat.step(450).y).toBeLessThan(21);
	for (let ms = 460; ms <= 1100; ms += 10) cat.step(ms);
	expect(cat.step(1110)).toMatchObject({ x: -7, y: 21, pressure: 1 });
	cat.step(1160);
	expect(cat.step(1400).extension).toBe(0);
});

it('immediately frees the pointer when it slips out, then pins it again', () => {
	const cat = createPlay();
	expect(cat.underPaw).toBe(false);
	cat.aim(185, 140, 0);
	for (let ms = 0; ms < 300; ms += 10) cat.step(ms);
	cat.aim(145, 140, 300);
	expect(cat.underPaw).toBe(false);
	for (let ms = 300; ms < 600; ms += 10) cat.step(ms);
	expect(cat.underPaw).toBe(true);
	cat.aim(162, 85, 600);
	cat.step(600);
	expect(cat.underPaw).toBe(false);
	for (let ms = 610; ms <= 900; ms += 10) cat.step(ms);
	expect(cat.underPaw).toBe(true);
	cat.aim(400, 85, 900);
	expect(cat.underPaw).toBe(false);
});

it('can bat above her ears without hitting the button', () => {
	const cat = createPlay();
	cat.aim(167, -12, 0);
	let highest = 0;
	for (let ms = 0; ms <= 2000; ms += 10) highest = Math.min(highest, cat.step(ms).y);
	expect(highest).toBe(-131);
	const limited = createPlay();
	limited.aim(167, -12, 0, false, 125);
	expect(limited.moving).toBe(false);
});

it('centres either paw on the body of the arrow even after a one-pixel nudge', () => {
	for (const [paw, x] of [
		[71, 27],
		[167, 211]
	]) {
		const cat = createPlay();
		const scale = 0.6;
		cat.aim(x, 149, 0);
		for (let ms = 0; ms < 300; ms += 10) cat.step(ms);
		cat.aim(400, 149, 300);
		expect(cat.underPaw).toBe(false);
		for (let ms = 300; ms < 650; ms += 10) cat.step(ms);
		cat.aim(x, 149, 650);
		for (let ms = 650; ms < 1100; ms += 10) cat.step(ms);
		cat.aim(x, 149 - scale, 1100);
		expect(cat.underPaw).toBe(false);
		for (let ms = 1100; ms < 1400; ms += 10) cat.step(ms);
		const pose = cat.step(1400);
		expect(cat.underPaw).toBe(true);
		expect(pose).toMatchObject({ paw, pressure: 1 });
		expect(pose.y).toBeCloseTo(29.4);
		const [dx, dy] = pawOffset(pose, scale);
		expect(Math.abs(dx) / scale).toBeCloseTo(5);
		expect(dy / scale).toBeCloseTo(9);
	}
});

it('reaches as far beside the ears as above them and stops short of the dishes', () => {
	for (const [x, y] of [
		[15, 29],
		[-40, 100],
		[280, 100],
		[275, 119],
		[275, 127]
	]) {
		const cat = createPlay();
		cat.aim(x, y, 0, true);
		for (let ms = 0; ms < 450; ms += 10) cat.step(ms);
		const pose = cat.step(450);
		expect(pose, `at ${x},${y}`).toMatchObject({
			extension: 1,
			y: y - 119,
			x: x < 119 ? 71 - x : x - 167
		});
	}
	for (const [x, y] of [
		[300, 90],
		[167, -30],
		[275, 163]
	]) {
		const cat = createPlay();
		cat.aim(x, y, 0);
		expect(cat.moving).toBe(false);
	}
});
