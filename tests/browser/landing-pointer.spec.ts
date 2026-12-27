import { expect, test } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import LandingPage from '../../src/routes/(public)/+page.svelte';

async function catchAboveCloth(x: number) {
	await render(LandingPage, { data: { prices: [] } });
	const cat = document.querySelector<SVGSVGElement>('svg.cat')!;
	cat.scrollIntoView({ block: 'center', behavior: 'instant' });
	const box = cat.getBoundingClientRect();
	const unit = box.width / 240;
	await expect
		.poll(() => {
			cat.dispatchEvent(
				new PointerEvent('pointerdown', {
					bubbles: true,
					pointerType: 'touch',
					clientX: box.left + x * unit,
					clientY: box.top + 113 * unit
				})
			);
			return document.querySelectorAll('.forelegs path[fill="var(--fur)"]').length;
		})
		.toBe(2);
	return { box, unit };
}

test('both elbows rest on the cloth when the paws hang over the edge', async () => {
	const { box, unit } = await catchAboveCloth(125);
	// Hit-test painted elbows. The SVG bounds include parts hidden by a clip.
	await expect
		.poll(() => {
			const arms = [
				...document.querySelectorAll<SVGPathElement>('.forelegs path[fill="var(--fur)"]')
			];
			for (const arm of arms) arm.style.pointerEvents = 'all';
			return [71, 167].every((x) => {
				const stack = document.elementsFromPoint(box.left + x * unit, box.top + 124 * unit);
				return arms.some((arm) => stack.includes(arm));
			});
		})
		.toBe(true);
});

test('the far foreleg stays solid under the chin when both paws meet above the cloth', async () => {
	const { box, unit } = await catchAboveCloth(165);
	// The left paw crosses her chest and lands on the other paw a beat later.
	const paw = document.querySelector<SVGPathElement>(
		'.forelegs [transform*="scale(-1"] path[fill="#fff"]'
	)!;
	await expect.poll(() => paw.getBoundingClientRect().left).toBeGreaterThan(box.left + 130 * unit);
	const arm = document.querySelector<SVGPathElement>(
		'.forelegs [transform*="scale(-1"] path[fill="var(--fur)"]'
	)!;
	for (const y of [106, 116]) expect(arm.isPointInFill(new DOMPoint(134, y))).toBe(true);
});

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

test('a resting paw still covers the pointer in the header fade', async () => {
	await render(LandingPage, { data: { prices: [] } });
	const paw = document.querySelector<SVGPathElement>('.cat path[fill="#fff"]')!;
	const cursor = document.querySelector<HTMLElement>('[data-cat-pointer]')!;
	const box = paw.getBoundingClientRect();
	const clientX = box.x + box.width / 2;
	const clientY = 96;
	window.scrollBy({ top: box.y + box.height / 2 - clientY, behavior: 'instant' });
	// Move just the pointer, before the next pointermove wakes the cat.
	paw.dispatchEvent(
		new PointerEvent('pointerrawupdate', {
			bubbles: true,
			pointerType: 'mouse',
			clientX,
			clientY
		})
	);
	await expect.element(cursor).toBeVisible();
	await expect
		.poll(() => document.querySelector('.veil .fade')!.getBoundingClientRect().bottom)
		.toBeGreaterThan(clientY);
	const capture = () => page.screenshot({ element: paw, save: false });
	// A mark fully inside the paw must make no difference to the rendered pixels.
	cursor.style.background = 'linear-gradient(black,black) center / 4px 4px no-repeat';
	// The header is still fading in, and the cat can blink, so wait until two pictures are the same.
	let marked = await capture();
	await expect
		.poll(async () => {
			const before = marked;
			marked = await capture();
			return marked === before;
		})
		.toBe(true);
	cursor.style.background = 'none';
	expect(await capture()).toBe(marked);
});
