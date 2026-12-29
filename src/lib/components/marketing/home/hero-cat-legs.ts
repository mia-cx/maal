import { table } from './hero-cat-motion';

type Point = { x: number; y: number };

export const fraction = (value: number) => Math.max(0, Math.min(1, value));

/**
 * The right foreleg from her chest to the paw, in the 240 × 140 drawing. Below the jaw it comes out
 * from under her head with a bent elbow. In the air it grows out of her chest, in front of her face.
 */
export function foreleg(chest: number, paw: Point) {
	const folded = paw.y > 90 && chest - paw.x > 12;
	return folded || paw.y > table - 16 ? bentLeg(chest, paw) : raisedLeg(chest, paw);
}

function raisedLeg(chest: number, { x, y }: Point) {
	// The paw covers the shoulder for the first half paw-width of an inward reach.
	const fold = fraction((chest - x - 10) / 20) * fraction((y - 60) / 24);
	const shoulderX = chest + 6 * fold - 3 * fraction((table - y - 10) / 30);
	const shoulderY = Math.max(table - 19, y - 9);
	const length = Math.hypot(x - shoulderX, y - shoulderY);
	const direction = Math.atan2(y - shoulderY, x - shoulderX);
	const across = Math.cos(direction);
	const down = Math.sin(direction);
	const size = Math.min(1, length / 28);
	const elbow = 16 * size;
	const wrist = 13 * size;
	// Both sides follow the same bend so a turn of the wrist can't pinch the arm.
	const bend = size * (8 * Math.min(0, down) + 4 * Math.max(0, across));
	const point = (along: number, offset: number) =>
		`${shoulderX + along * across + offset * down} ${shoulderY + along * down - offset * across}`;
	const forearm = length * 0.6;
	const turn = `translate(${shoulderX} ${shoulderY}) rotate(${(direction * 180) / Math.PI})`;
	return {
		bent: false,
		// The solid line grows from the wrist as the paw folds in, so no loose end shows.
		trace: fraction((fold - 0.4) * 8),
		stripes: length > 35 && `${turn} translate(${forearm} ${-5 - bend * 0.5})`,
		outline: `M${x} ${y}L${point(length, -wrist)}
			C${point(forearm, -wrist + bend)} ${point(length / 3, -elbow)} ${point(0, -elbow)}
			A${elbow} ${elbow} 0 0 1 ${point(0, elbow)}
			C${point(length / 3, elbow)} ${point(forearm, wrist + bend)} ${point(length, wrist)}Z`
	};
}

/**
 * The shoulder sits behind her cheek and the elbow points away from her. It bends more the closer
 * the paw is, and never straightens into a tube.
 */
function bentLeg(chest: number, paw: Point) {
	const shoulder = { x: chest - 9, y: 86 };
	const fold = fraction((chest + 8 - paw.x) / 30);
	const reach = Math.hypot(paw.x - shoulder.x, paw.y - shoulder.y);
	const bend = (7 + 9 * fraction((105 - reach) / 50)) / reach;
	const elbow = {
		x: (shoulder.x + paw.x) / 2 + (paw.y - shoulder.y) * bend,
		y: (shoulder.y + paw.y) / 2 - (paw.x - shoulder.x) * bend
	};
	// Folded up to her chin, the elbow still shows below the jaw, beside the paw.
	if (paw.x < shoulder.x) {
		elbow.x = Math.max(elbow.x, Math.min(shoulder.x, paw.x + 24));
		elbow.y = Math.max(elbow.y, table - 6);
	}
	const upper = Math.atan2(elbow.y - shoulder.y, elbow.x - shoulder.x);
	// Positive when the forearm folds in, also past straight left where the angle itself jumps.
	const across = Math.atan2(paw.y - elbow.y, paw.x - elbow.x) - upper;
	const turned = Math.atan2(Math.sin(across), Math.cos(across));
	const fore = upper + turned;
	const middle = upper + turned / 2;
	const mitre = 15 / Math.max(0.7, Math.cos(turned / 2));
	// A sharper fold gets a rounder elbow, or it would end in a point.
	const round = 0.4 + 0.5 * fraction(Math.abs(turned) - 0.9);
	/** A point beside the leg. Positive is the outside of the elbow. */
	const beside = (from: Point, angle: number, offset: number) => ({
		x: from.x + offset * Math.sin(angle),
		y: from.y - offset * Math.cos(angle)
	});
	const write = ({ x, y }: Point) => `${x} ${y}`;
	const between = (a: Point, b: Point, t: number) => ({
		x: a.x + (b.x - a.x) * t,
		y: a.y + (b.y - a.y) * t
	});
	// Straight bones with one rounded corner, so the bend reads as an elbow.
	const bones = (sign: number) => {
		// Reaching out, the inside flares into her flank like an armpit. Folded in, it is narrow, so
		// the end of the leg never shows below her jaw.
		const top = beside(shoulder, upper, sign > 0 ? 17 : 21 * fold - 30);
		const corner = beside(elbow, middle, sign > 0 ? mitre : 6 * fold - 6 - mitre);
		const end = beside(paw, fore, sign * 13);
		return [top, between(corner, top, round), corner, between(corner, end, round), end].map(write);
	};
	const [insideTop, insideUpper, insideElbow, insideFore, insideEnd] = bones(-1);
	const [outsideTop, outsideUpper, outsideElbow, outsideFore, outsideEnd] = bones(1);
	const turn = `rotate(${(fore * 180) / Math.PI})`;
	return {
		bent: true,
		// Over her chest only the forearm gets a line, and it stays open towards the shoulder.
		trace: 0.6 * fold,
		stripes: reach > 45 && `translate(${write(between(elbow, paw, 0.4))}) ${turn} translate(0 -7)`,
		outline: `M${write(paw)}L${insideEnd}L${insideFore}Q${insideElbow} ${insideUpper}L${insideTop}
			L${outsideTop}L${outsideUpper}Q${outsideElbow} ${outsideFore}L${outsideEnd}Z`
	};
}
