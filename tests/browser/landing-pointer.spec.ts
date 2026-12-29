import { expect, test } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-svelte';
import LandingPage from '../../src/routes/(public)/+page.svelte';

async function catchAboveCloth(x: number, legs = 2) {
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
		.toBe(legs);
	return { box, unit };
}

test('a leg that reaches out grows out of her body, with no line across her chest', async () => {
	const { box, unit } = await catchAboveCloth(250, 1);
	const paw = document.querySelectorAll('.forelegs path[fill="#fff"]')[1];
	await expect.poll(() => paw.getBoundingClientRect().right).toBeGreaterThan(box.left + 250 * unit);
	const fur = document.querySelector('.forelegs path[fill="var(--fur)"]')!;
	const ink = [...fur.parentElement!.querySelectorAll<SVGPathElement>('path:not([transform])')];
	for (const path of ink) path.style.pointerEvents = 'stroke';
	const inked = (x: number, y: number) =>
		document
			.elementsFromPoint(box.left + x * unit, box.top + y * unit)
			.some((element) => ink.includes(element as SVGPathElement));
	const across = (from: number, to: number) =>
		Array.from({ length: to - from }, (_, x) => x + from).filter((x) =>
			[96, 98, 100, 102, 104, 106, 108, 110, 112, 114, 116].some((y) => inked(x, y))
		);
	// Past her side the leg does have a line, so an empty chest is not a missed measurement.
	expect(across(205, 215)).not.toEqual([]);
	expect(across(150, 188)).toEqual([]);
});

test('both legs come from under her head and rest their elbows on the cloth', async () => {
	const { box, unit } = await catchAboveCloth(125);
	// Hit-test the paint. The SVG bounds include parts hidden by a clip.
	const legAt = (x: number, y: number) => {
		const legs = [
			...document.querySelectorAll<SVGPathElement>('.forelegs path[fill="var(--fur)"]')
		];
		for (const leg of legs) leg.style.pointerEvents = 'all';
		const stack = document.elementsFromPoint(box.left + x * unit, box.top + y * unit);
		return legs.some((leg) => stack.includes(leg));
	};
	const elbows = [98, 146].map((x) => [x, 122]);
	const cheeks = [76, 162].map((x) => [x, 95]);
	await expect
		.poll(() => [...elbows, ...cheeks].map(([x, y]) => legAt(x, y)))
		.toEqual([true, true, false, false]);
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

test('the pointer is in front of a paw in the air, and under it once it lands on the table', async () => {
	await page.viewport(1280, 860);
	await render(LandingPage, { data: { prices: [] } });
	const cat = document.querySelector<SVGSVGElement>('svg.cat')!;
	const cursor = document.querySelector<HTMLElement>('[data-cat-pointer]')!;
	const paw = document.querySelectorAll<SVGPathElement>('.forelegs path[fill="#fff"]')[1]!;
	cat.scrollIntoView({ block: 'center', behavior: 'instant' });
	const box = cat.getBoundingClientRect();
	const unit = box.width / 240;
	/** Where the pointer is, once the paw reaches it. */
	const pointAt = (x: number, y: number) => () => {
		const [clientX, clientY] = [box.left + x * unit, box.top + y * unit];
		cursor.style.pointerEvents = paw.style.pointerEvents = 'none';
		document
			.elementFromPoint(clientX, clientY)!
			.dispatchEvent(
				new PointerEvent('pointermove', { bubbles: true, pointerType: 'mouse', clientX, clientY })
			);
		cursor.style.pointerEvents = paw.style.pointerEvents = 'all';
		const stack = document.elementsFromPoint(clientX, clientY);
		const [front, paws] = [stack.indexOf(cursor), stack.indexOf(paw)];
		return front < 0 || paws < 0 ? 'apart' : front < paws ? 'in front' : 'under';
	};
	await expect.poll(pointAt(205, 60), { timeout: 4000, interval: 20 }).toBe('in front');
	await expect.poll(pointAt(175, 140), { timeout: 4000, interval: 20 }).toBe('under');
});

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
	/**
	 * The paw, with a mark on the pointer that is fully inside it. There is always a mark, because the
	 * browser draws the paw a fraction of a pixel elsewhere without one.
	 */
	const captureWith = (color: string) => {
		cursor.style.background = `linear-gradient(${color},${color}) center / 4px 4px no-repeat`;
		return page.screenshot({ element: paw, save: false });
	};
	// Its colour must make no difference. The header still fades in and the cat can blink, so try again
	// until nothing moves between the two. A mark that shows is never the same.
	await expect
		.poll(async () => (await captureWith('black')) === (await captureWith('red')))
		.toBe(true);
});
