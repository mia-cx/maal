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
