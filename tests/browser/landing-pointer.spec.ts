import { expect, test } from 'vitest';
import { render } from 'vitest-browser-svelte';
import LandingPage from '../../src/routes/(public)/+page.svelte';

test.each(['mouse', 'pen'])(
	'the %s passes under either resting paw before the cat swats',
	async (pointerType) => {
		await render(LandingPage, { data: { prices: [] } });
		const cursor = document.querySelector<HTMLElement>('[data-cat-pointer]')!;
		const paws = document.querySelectorAll<SVGPathElement>('.cat path[fill="#fff"]');
		expect(paws).toHaveLength(2);
		const point = (x: number, y: number) => {
			const target = document.elementFromPoint(x, y)!;
			target.dispatchEvent(
				new PointerEvent('pointermove', {
					bubbles: true,
					pointerType,
					clientX: x,
					clientY: y
				})
			);
			return getComputedStyle(target).cursor;
		};
		point(20, 20);
		await expect.element(cursor).toBeVisible();

		// Hit-test the paint order before the first animation frame moves either paw.
		for (const paw of paws) {
			const box = paw.getBoundingClientRect();
			const x = box.x + box.width / 2;
			const y = box.y + box.height / 2;
			expect(point(x, y)).toBe('none');
			cursor.style.pointerEvents = paw.style.pointerEvents = 'all';
			const stack = document.elementsFromPoint(x, y);
			cursor.style.pointerEvents = paw.style.pointerEvents = '';
			expect(stack.indexOf(paw)).toBeGreaterThanOrEqual(0);
			expect(stack.indexOf(cursor)).toBeGreaterThan(stack.indexOf(paw));
		}
	}
);
