import { expect, it } from 'vitest';
import { cursorScale } from './cursors';

it('keeps the cursor at its native size when the page zooms in either direction', () => {
	const start = { screenX: 680, screenY: 422, clientX: 450, clientY: 200 };
	for (const [screenX, screenY, clientX, clientY, zoom] of [
		[520, 302, 450 - 160 / 1.5, 120, 1.5],
		[680, 522, 450, 280, 1.25],
		[760, 422, 550, 200, 0.8],
		[760, 482, 530, 260, 1]
	]) {
		const scale = cursorScale(start, { screenX, screenY, clientX, clientY });
		expect(28 * scale * zoom).toBeCloseTo(28);
	}
});
