import { expect, it } from 'vitest';

import { flank, foreleg } from './hero-cat-legs';
import { table } from './hero-cat-motion';

it.each([
	['under her chin', 142, 139],
	['straight down', 119, 165],
	['across to her other side', 60, 150]
])('her side runs on into the leg that reaches %s over the cloth', (_, x, y) => {
	const side = flank(6, 0, 0);
	const { outline } = foreleg(167, { x, y }, side);
	const points = outline.match(/-?[\d.]+ -?[\d.]+/g)!.map((point) => point.split(' ').map(Number));
	// The leg's outer line passes exactly where her side meets the cloth, so no line starts beside it.
	const [nearX, nearY] = points.reduce((a, b) =>
		Math.hypot(a[0]! - side.x, a[1]! - table) < Math.hypot(b[0]! - side.x, b[1]! - table) ? a : b
	);
	expect(nearX).toBeCloseTo(side.x);
	expect(nearY).toBeCloseTo(table);
});

it('a leg stays thick on its way from straight up to sideways', () => {
	const side = flank(6, 0, 0);
	const widths = Array.from({ length: 13 }, (_, step) => {
		const angle = (step * Math.PI) / 24;
		const paw = { x: 170 + 75 * Math.sin(angle), y: 105 - 75 * Math.cos(angle) };
		const { outline } = foreleg(167, paw, side);
		// Every corner and curve of the outline as short straight pieces.
		const line: number[][] = [];
		for (const [, command, numbers] of outline.matchAll(/([MLC])([^MLCZ]+)/g)) {
			const points = numbers!
				.match(/-?[\d.]+ -?[\d.]+/g)!
				.map((pair) => pair.split(' ').map(Number));
			if (command !== 'C') line.push(points[0]!);
			else {
				const curve = [line.at(-1)!, ...points];
				for (let t = 0.05; t < 1.01; t += 0.05) {
					const share = [(1 - t) ** 3, 3 * t * (1 - t) ** 2, 3 * t * t * (1 - t), t ** 3];
					line.push(
						[0, 1].map((axis) => curve.reduce((sum, p, i) => sum + p[axis]! * share[i]!, 0))
					);
				}
			}
		}
		// Where a cut across the leg, 28 units before the paw, meets the outline.
		const [along, across] = [
			[Math.sin(angle), -Math.cos(angle)],
			[Math.cos(angle), Math.sin(angle)]
		] as const;
		const seen = line.map(([x, y]) => [
			(x! - paw.x) * along[0] + (y! - paw.y) * along[1] + 28,
			(x! - paw.x) * across[0] + (y! - paw.y) * across[1]
		]);
		const cuts = seen.flatMap(([u, v], i) => {
			const [nextU, nextV] = seen[(i + 1) % seen.length]!;
			return u! < 0 === nextU! < 0 ? [] : [v! + ((nextV! - v!) * u!) / (u! - nextU!)];
		});
		return Math.max(...cuts) - Math.min(...cuts);
	});
	expect(Math.min(...widths)).toBeGreaterThan(20);
});

it('still draws a leg when the paw lands exactly on her shoulder', () => {
	expect(foreleg(167, { x: 158, y: 86 }, flank(6, 0, 0)).outline).not.toContain('NaN');
});

/** Every point of the outline, without the paw itself. */
const corners = (outline: string) =>
	outline
		.match(/-?[\d.]+ -?[\d.]+/g)!
		.slice(1)
		.map((point) => point.split(' ').map(Number) as [number, number]);

it('as the paw comes home, the leg draws in until the resting paw covers all that is left', () => {
	const side = flank(0, 0, 0);
	const sticksOut = (extension: number) => {
		const { outline } = foreleg(167, { x: 167, y: table }, side, extension);
		return Math.max(...corners(outline).map(([x, y]) => Math.max(x - side.x, y - table)));
	};
	expect(sticksOut(1)).toBeGreaterThan(5);
	expect(sticksOut(0.5)).toBeLessThan(sticksOut(1));
	expect(sticksOut(0)).toBeLessThan(2);
});

it.each([
	[130, 120, 0.6],
	[144, 113, 0.48],
	[150, 113, 0.36],
	[155, 124, 0.6]
])('a leg that folds in from under her chin stays on her side line, paw at %i %i', (x, y, t) => {
	const side = flank(3, 0, 0);
	const { outline } = foreleg(167, { x, y }, side, t);
	const gaps = corners(outline).map(([x, y]) => Math.hypot(x - side.x, y - table));
	expect(Math.min(...gaps)).toBeLessThan(2.5);
});

it('the top of a leg beside her never shows on her cheek before her head covers it', () => {
	const side = flank(6, 0, 0);
	const jaw = 110;
	for (let y = 50; y < table; y++) {
		const { outline, behind } = foreleg(167, { x: 197, y }, side, 1, jaw);
		if (behind > 0.7) continue;
		// The two corners where the leg starts, before the curve that runs to the paw.
		const [, ...top] = outline.match(/L\S+ ([\d.]+)L\S+ ([\d.]+)C[^C]+$/)!;
		for (const height of top) expect(Number(height)).toBeGreaterThanOrEqual(jaw);
	}
});

it('her head comes over a raised leg little by little as the paw moves sideways', () => {
	const side = flank(6, 0, 0);
	const steps = Array.from({ length: 131 }, (_, i) =>
		foreleg(167, { x: 215, y: 40 + i * 0.5 }, side)
	);
	const cover = steps.map(({ behind }) => behind);
	expect([cover[0], cover.at(-1)]).toEqual([0, 1]);
	for (const [i, now] of cover.slice(1).entries()) expect(now - cover[i]!).toBeLessThan(0.1);
});
