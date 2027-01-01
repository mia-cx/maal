import { table } from './hero-cat-motion';

type Point = { x: number; y: number };
type Flank = ReturnType<typeof flank>;

export const fraction = (value: number) => Math.max(0, Math.min(1, value));

/**
 * The right foreleg from her body to the paw, in the 240 × 140 drawing. Low or sideways it comes from
 * under her head with a bent elbow. Going up it stands before her cheek. In between, one shape turns
 * into the other, so a paw that sways never makes the leg jump.
 *
 * `extension` goes to 0 as the paw comes home. The paw then covers what is left of the leg, so nothing
 * is seen to vanish when it is no longer drawn. `jaw` is the height of her jaw above the leg.
 */
export function foreleg(chest: number, paw: Point, flank: Flank, extension = 1, jaw = 114) {
	const sideways = fraction(1.4 - ((table - 6 - paw.y) / Math.max(1, paw.x - flank.x + 14)) * 1.2);
	const low = fraction((paw.y - table + 26) / 10);
	const folded = fraction((paw.y - 84) / 8) * fraction((chest - paw.x - 6) / 8);
	const beside = paw.x > flank.x - 14 && sideways > 0;
	const behind = Math.max(beside ? sideways : 0, low, folded);
	const [up, bent] = [raisedLeg(chest, paw, flank), bentLeg(chest, paw, flank)];
	// Beside her, the outside of a raised leg is the underside of one that reaches out.
	const from = beside ? up.points.toReversed() : up.points;
	// The top of a bent leg lies behind her cheek, so it only goes up there once her head covers it.
	const highest = jaw - 50 * fraction((behind - 0.7) / 0.3);
	const points = from.map((point, i) => {
		const reached = between(point, bent.points[i]!, behind);
		if (beside && (i === 6 || i === 7)) reached.y = Math.max(reached.y, highest);
		// Coming home, the leg folds against her side and the edge of the cloth. Its corner stays where
		// her side meets the cloth, so it never comes loose from her. Above it her own line is enough.
		const y = Math.min(reached.y, table + 1.5);
		const above = Math.max(0, table - y);
		const x = Math.min(reached.x, flank.x - flank.slope * above - Math.min(4, above));
		return between({ x, y }, reached, extension);
	});
	const line = points.map(write);
	const under = behind === 1 ? underside(points, flank, paw.y > table - 3) : undefined;
	const outside = `L${line.slice(5, 8).join('L')}C${line.slice(8, 11).join(' ')}L${line[11]}`;
	return {
		// How far her head lies over the leg. At 0 the leg is in front of her cheek.
		behind,
		underside: under,
		// What gets a line where the leg is not on her chest.
		inked: under && outside.replace('L', 'M'),
		trace: up.trace + (bent.trace - up.trace) * behind,
		// A leg that is almost home is too short for stripes.
		stripes: extension > 0.7 && (behind === 1 ? bent.stripes : !behind && up.stripes),
		outline: `M${write(paw)}L${line.slice(0, 2).join('L')}C${line.slice(2, 5).join(' ')}${outside}Z`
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
	const tucked = fraction((shoulder.x + 6 - paw.x) / 16);
	elbow.x += Math.max(0, Math.min(shoulder.x, paw.x + 24) - elbow.x) * tucked;
	elbow.y += Math.max(0, table - 6 - elbow.y) * tucked;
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
	const { top, corner, end } = outside;
	// With her elbow above the cloth, it is her forearm that crosses the edge. Further outside her
	// flank it then bends well by itself.
	const [from, to] = corner.y > table ? [top, corner] : [corner, end];
	const leaves = from.x + ((to.x - from.x) * (table - from.y)) / Math.max(1, to.y - from.y);
	const low = fraction(corner.y - table);
	const near = fraction((flank.x + 8 + 4 * low - leaves) / (3 + 3 * low));
	const join = near * fraction(Math.max(corner.y, end.y) - table);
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
 * The underside of a leg that reaches out: one pen stroke from where it leaves her body, since a line
 * that is only cut off there would start flat. With the paw on the cloth, that is where the leg comes
 * over its edge, and the fur between the leg, her side and the cloth is `filled`.
 */
function underside(
	[end, bendEnd, handleEnd, handleTop, bendTop, top]: Point[],
	flank: Flank,
	overCloth: boolean
) {
	const bend = Array.from({ length: 25 }, (_, i) => {
		const t = i / 24;
		const [a, b, c] = [
			between(bendTop, handleTop, t),
			between(handleTop, handleEnd, t),
			between(handleEnd, bendEnd, t)
		];
		return between(between(a, b, t), between(b, c, t), t);
	});
	const line = [top, ...bend, end];
	const within = ({ x, y }: Point) =>
		y < table && (overCloth || x < flank.x - flank.slope * (table - y));
	const last = line.findLastIndex(within);
	if (last < 0 || last === line.length - 1) return;
	let [inside, start] = [line[last]!, line[last + 1]!];
	for (let i = 0; i < 8; i++) {
		const middle = between(inside, start, 0.5);
		if (within(middle)) inside = middle;
		else start = middle;
	}
	const corner = { x: flank.x - 5, y: table - 0.5 };
	return {
		stroke: `M${[start, ...line.slice(last + 1)].map(write).join('L')}`,
		filled:
			overCloth && start.x > corner.x
				? `M${[...line.slice(0, last + 1), { x: start.x, y: corner.y }, corner].map(write).join('L')}Z`
				: undefined
	};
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
