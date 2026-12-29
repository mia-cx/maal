import { table } from './hero-cat-motion';

type Point = { x: number; y: number };
type Flank = ReturnType<typeof flank>;

export const fraction = (value: number) => Math.max(0, Math.min(1, value));

/**
 * The right foreleg from her body to the paw, in the 240 × 140 drawing. Low or sideways it comes from
 * under her head with a bent elbow. Going up it stands before her cheek. In between, one shape turns
 * into the other, so a paw that sways never makes the leg jump.
 */
export function foreleg(chest: number, paw: Point, flank: Flank) {
	const sideways = fraction(1.4 - ((table - 6 - paw.y) / Math.max(1, paw.x - flank.x + 14)) * 1.2);
	const low = fraction((paw.y - table + 26) / 10);
	const folded = fraction((paw.y - 84) / 8) * fraction((chest - paw.x - 6) / 8);
	const beside = paw.x > flank.x - 14 && sideways > 0;
	const behind = Math.max(beside ? sideways : 0, low, folded);
	const [up, bent] = [raisedLeg(chest, paw, flank), bentLeg(chest, paw, flank)];
	// Beside her, the outside of a raised leg is the underside of one that reaches out.
	const from = beside ? up.points.toReversed() : up.points;
	const line = from.map((point, i) => write(between(point, bent.points[i]!, behind)));
	return {
		bent: behind > 0,
		crease: behind === 1 ? bent.crease : undefined,
		trace: up.trace + (bent.trace - up.trace) * behind,
		stripes: behind === 1 ? bent.stripes : !behind && up.stripes,
		outline: `M${write(paw)}L${line.slice(0, 2).join('L')}C${line.slice(2, 5).join(' ')}
			L${line.slice(5, 8).join('L')}C${line.slice(8, 11).join(' ')}L${line[11]}Z`
	};
}

function raisedLeg(chest: number, paw: Point, flank: Flank) {
	const root = { x: flank.x - 14, y: table - 6 };
	const length = Math.hypot(paw.x - root.x, paw.y - root.y);
	/** The way to the right of a line, seen from her chest. Her elbow points there. */
	const right = (from: Point, to: Point) => {
		const size = Math.hypot(to.x - from.x, to.y - from.y) || 1;
		return { x: (from.y - to.y) / size, y: (to.x - from.x) / size };
	};
	const move = (from: Point, way: Point, by: number) => ({
		x: from.x + way.x * by,
		y: from.y + way.y * by
	});
	// The closer the paw, the more her elbow folds. It never straightens into a tube.
	const bend = 5 + 9 * fraction((56 - length) / 30);
	const elbow = move(between(root, paw, 0.5), right(root, paw), bend);
	elbow.y = Math.min(elbow.y, table - 10);
	const wrist = right(elbow, paw);
	const [outerWrist, innerWrist] = [move(paw, wrist, 13), move(paw, wrist, -13)];
	const outerElbow = move(elbow, right(root, paw), 15);
	const innerElbow = move(elbow, right(root, paw), -13);
	// Her side runs up into the outside of the leg. The inside comes down to her chest, where it has
	// no line.
	const side = (up: number) => ({ x: flank.x - flank.slope * up, y: table - up });
	const inner = { x: flank.x - 30, y: table - 5 };
	const reach = (to: Point, from: Point) => 0.5 * Math.hypot(to.x - from.x, to.y - from.y);
	const turn = (Math.atan2(paw.y - elbow.y, paw.x - elbow.x) * 180) / Math.PI;
	const fold = fraction((chest - paw.x - 10) / 20) * fraction((paw.y - 60) / 24);
	return {
		// The solid line grows from the wrist as the paw folds in, so no loose end shows.
		trace: fraction((fold - 0.4) * 8),
		stripes:
			length > 44 &&
			`translate(${write(between(elbow, paw, 0.3))}) rotate(${turn}) translate(0 -5)`,
		points: [
			innerWrist,
			innerWrist,
			between(innerWrist, innerElbow, 0.9),
			{ x: inner.x, y: inner.y - reach(innerElbow, inner) },
			inner,
			inner,
			side(5),
			side(5),
			side(5 + reach(outerElbow, side(5))),
			between(outerWrist, outerElbow, 0.9),
			outerWrist,
			outerWrist
		]
	};
}

/**
 * The shoulder sits behind her cheek and the elbow points away from her. It bends more the closer
 * the paw is, and never straightens into a tube.
 */
function bentLeg(chest: number, paw: Point, flank: Flank) {
	const shoulder = { x: chest - 9, y: 86 };
	const fold = fraction((chest + 8 - paw.x) / 30);
	const reach = Math.hypot(paw.x - shoulder.x, paw.y - shoulder.y) || 1;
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
	// Straight bones with one rounded corner, so the bend reads as an elbow.
	const bones = (sign: number) => {
		// Reaching out, the inside flares into her flank like an armpit. Folded in, it is narrow, so
		// the end of the leg never shows below her jaw.
		const top = beside(shoulder, upper, sign > 0 ? 17 : 21 * fold - 30);
		const corner = beside(elbow, middle, sign > 0 ? mitre : 6 * fold - 6 - mitre);
		const end = beside(paw, fore, sign * 13);
		const [bendTop, bendEnd] = [between(corner, top, round), between(corner, end, round)];
		// The same corner as a cubic, so its upper half can move on its own.
		const [handleTop, handleEnd] = [
			between(bendTop, corner, 2 / 3),
			between(bendEnd, corner, 2 / 3)
		];
		return { top, corner, bendTop, handleTop, handleEnd, bendEnd, end };
	};
	const inside = bones(-1);
	const outside = bones(1);
	// Where the leg would leave her chest over the cloth, her flank itself runs on into the leg.
	const { top, corner } = outside;
	const leaves = top.x + ((corner.x - top.x) * (table - top.y)) / (corner.y - top.y);
	const join = fraction((flank.x + 12 - leaves) / 6) * fraction(corner.y - table);
	const sweep = 5 + 0.45 * Math.hypot(corner.x - flank.x, corner.y - table);
	const below = { x: flank.x + sweep * flank.slope, y: table + sweep };
	const outsideHandle = between(outside.handleTop, below, join);
	const outsideTop = between(outside.bendTop, { x: flank.x, y: table }, join);
	// A longer handle keeps the wider sweep from kinking where the forearm starts. It stops short of
	// her flank, or the elbow would end in a point.
	const { bendEnd } = outside;
	const room = Math.max(0, flank.x - 7 - bendEnd.x) / Math.max(1, corner.x - bendEnd.x);
	const outsideEnd = between(bendEnd, corner, 2 / 3 + (Math.min(4 / 3, room) - 2 / 3) * join);
	const turn = `rotate(${(fore * 180) / Math.PI})`;
	return {
		// Over her chest only the forearm gets a line, and it stays open towards the shoulder.
		trace: 0.6 * fold,
		crease: crease(inside),
		stripes: reach > 45 && `translate(${write(between(elbow, paw, 0.4))}) ${turn} translate(0 -7)`,
		points: [
			inside.end,
			inside.bendEnd,
			inside.handleEnd,
			inside.handleTop,
			inside.bendTop,
			inside.top,
			top,
			outsideTop,
			outsideHandle,
			outsideEnd,
			bendEnd,
			outside.end
		]
	};
}

const write = ({ x, y }: Point) => `${x} ${y}`;

const between = (a: Point, b: Point, t: number) => ({
	x: a.x + (b.x - a.x) * t,
	y: a.y + (b.y - a.y) * t
});

/**
 * The line between leg and chest starts at the cloth. This runs a little way up from there, so that
 * it starts with the round end of a pen instead of a flat cut.
 */
function crease({ top, bendTop, handleTop, handleEnd, bendEnd, end }: Record<string, Point>) {
	const bend = Array.from({ length: 13 }, (_, i) => {
		const t = i / 12;
		const [a, b, c] = [
			between(bendTop, handleTop, t),
			between(handleTop, handleEnd, t),
			between(handleEnd, bendEnd, t)
		];
		return between(between(a, b, t), between(b, c, t), t);
	});
	const line = [top, ...bend, end];
	const last = line.findIndex(({ y }) => y >= table);
	if (last < 1) return;
	const [above, under] = [line[last - 1], line[last]];
	const cloth = between(above, under, (table - above.y) / (under.y - above.y));
	const length = Math.hypot(above.x - cloth.x, above.y - cloth.y);
	const start = between(cloth, above, Math.min(1, 2 / (length || 1)));
	return `M${start.x} ${start.y}L${cloth.x} ${cloth.y}L${under.x} ${under.y}`;
}

/** Where the right side of her body meets the cloth, and how it leans there, for a tilted body. */
export function flank(lift: number, shift: number, turn: number) {
	const angle = (turn * Math.PI) / 180;
	const at = (t: number) => {
		const x = 156 + 58 * t - 30 * t * t - 119;
		const y = 90 - lift + 6 * t + (44 + lift) * t * t - 113;
		return {
			x: x * Math.cos(angle) - y * Math.sin(angle) + 119 + shift,
			y: x * Math.sin(angle) + y * Math.cos(angle) + 113
		};
	};
	let [low, high] = [0, 1];
	for (let i = 0; i < 14; i++) {
		const middle = (low + high) / 2;
		if (at(middle).y < table) low = middle;
		else high = middle;
	}
	const [above, here] = [at(low - 0.02), at(low)];
	return { x: here.x, slope: (here.x - above.x) / (here.y - above.y) };
}
