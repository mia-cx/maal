import { expect, it } from 'vitest';
import { createPlay } from './hero-cat-motion';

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
	cat.aim(0, 0, 1300);
	expect(cat.step(1500).pressure).toBe(1);
	cat.step(1560);
	expect(cat.step(1900).extension).toBe(0);
});

it('puts the first paw down before the other paw crosses the table edge', () => {
	const cat = createPlay();
	cat.aim(185, 140, 0);
	for (let ms = 0; ms < 300; ms += 10) cat.step(ms);
	expect(cat.caught).toBe(true);
	cat.aim(43, 78, 300);
	expect(cat.caught).toBe(false);
	let down = false;
	for (let ms = 300; ms < 980; ms += 10) {
		const pose = cat.step(ms);
		if (pose.extension === 0) down = true;
		if (!down) expect(pose).toMatchObject({ paw: 167, over: true });
	}
	expect(cat.step(980)).toMatchObject({ paw: 71, over: false, extension: 1 });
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
	expect(cat.caught).toBe(false);
	for (let ms = 710; ms < 1200; ms += 10) cat.step(ms);
	expect(cat.step(1200).extension).toBe(0);
	expect(cat.moving).toBe(false);
});
