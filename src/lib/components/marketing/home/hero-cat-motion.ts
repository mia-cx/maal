/** Resting paw centres and cloth edge in the 240 × 140 drawing. */
export const paws = [71, 167];
export const table = 119;
export const reach = 56;
const shoulderHeight = 16;
const armLength = 118;
export const upReach = shoulderHeight + armLength;

type Target = { x: number; y: number; over: boolean; touch: boolean };
type Phase = 'rest' | 'wind-up' | 'hover' | 'reach' | 'hold' | 'return';

const cursorSize = 28;
const pawRadius = 22;
const centre = (paws[0] + paws[1]) / 2;
const padWidth = 36;
const resting = {
	x: 0,
	y: 0,
	paw: paws[1],
	over: false,
	extension: 0,
	pull: 0,
	pressure: 0,
	recoil: 0,
	wrist: 0
};
const wait = (min: number, max: number) => min + Math.random() * (max - min);
const distance = (a: typeof resting | Target, b: Target) => Math.hypot(a.x - b.x, a.y - b.y);
// Critically damped step response, normalised so the paw lands exactly on the tip.
function spring(t: number) {
	return (1 - (1 + 6 * t) * Math.exp(-6 * t)) / (1 - 7 * Math.exp(-6));
}

/** Shift the pad along the arrow shaft so its coral tail stays clear of either paw. */
export function pawOffset(pose: typeof resting, scale: number) {
	const side = pose.paw === paws[0] ? -1 : 1;
	const direction = Math.atan(0.5) + (side * pose.wrist * Math.PI) / 180;
	const radius = Math.hypot(pawRadius * Math.sin(direction), 16 * Math.cos(direction));
	const offset = scale ? (Math.max(0, radius - 12 * scale) * pose.pressure) / Math.sqrt(5) : 0;
	return [side * offset, 2 * offset];
}

/** The nearer paw pins the tip. Within shared reach the other closes alongside it. */
export function createPlay() {
	const arms = paws.map(createPaw);
	let lead = 1;
	let other = { ...resting, paw: paws[0] };
	return {
		aim(x: number, y: number, now: number, touch = false, scale = 1, height = upReach) {
			const nearest = x < centre ? 0 : 1;
			// Share the gap as the pointer crosses the middle so neither paw jumps a full width.
			const offset = Math.max(0, padWidth / 2 - Math.abs(x - centre));
			if (arms[nearest].aim(x, y, now, touch, scale, height, offset)) lead = nearest;
			arms[1 - nearest].aim(x, y, now, touch, scale, height, padWidth - offset);
		},
		step(now: number) {
			other = arms[1 - lead].step(now);
			return arms[lead].step(now);
		},
		get other() {
			return other;
		},
		get sleepy() {
			return arms[lead].sleepy;
		},
		get underPaw() {
			return arms.some((arm) => arm.underPaw);
		},
		get moving() {
			return arms.some((arm) => arm.moving);
		}
	};
}

function createPaw(paw: number) {
	const rest = { ...resting, paw };
	let phase: Phase = 'rest';
	let pose = rest;
	let from = rest;
	let pointer: Target | undefined;
	let goal: Target;
	let started = 0;
	let moved = 0;
	let lastFrame = 0;
	let due = Infinity;
	let escaped = Infinity;
	let slow = false;
	let double = false;
	let near = false;
	let grip = 0;

	function enter(next: Phase, now: number) {
		phase = next;
		started = now;
		from = pose;
		due = Infinity;
	}

	function aim(
		x: number,
		y: number,
		now: number,
		touch: boolean,
		scale: number,
		height: number,
		offset: number
	) {
		const left = paw === paws[0];
		const target = { x: (x - paw) * (left ? -1 : 1), y: y - table, over: y >= table, touch };
		// Allow for the tail of the arrow while it is passing beneath an extended paw.
		const span = Math.hypot(target.x, target.y + shoulderHeight);
		near =
			!touch &&
			span <= armLength + pawRadius + cursorSize * scale &&
			target.y <= reach + pawRadius + cursorSize * scale;
		grip = 2 * scale;
		// The outer dishes come closer to the edge of the cloth than the centre dish.
		const depth = reach - Math.min(38, Math.max(0, target.x - 42));
		if (span > armLength || target.y < -height || target.y > depth) {
			if (pointer && !pointer.touch) {
				pointer = undefined;
				escaped = now + 250;
			}
			return false;
		}
		target.x += offset;
		if (phase === 'hover' && pointer && distance(pointer, target) > 8) due = now;
		slow = false;
		pointer = target;
		escaped = Infinity;
		moved = now;
		if (phase === 'rest') return true;
		if (phase === 'return' || target.over !== goal.over || (phase === 'hold' && touch)) {
			goal = target;
			enter('reach', now);
		} else if (phase === 'reach' && from.over !== goal.over) {
			// Follow the pointer through the edge instead of landing on the edge and hopping again.
			goal = target;
		} else if (phase === 'hold' && !goal.touch) {
			due = distance(pose, target) > grip ? Math.min(due, now + wait(60, 120)) : Infinity;
		}
		return true;
	}

	function step(now: number) {
		const age = now - started;
		const elapsed = (duration: number) => Math.min(1, age / duration);
		if (phase !== 'return' && phase !== 'rest' && now >= escaped) {
			enter('return', now);
			return pose;
		}

		switch (phase) {
			case 'rest':
				if (pointer) {
					goal = pointer;
					pose = { ...rest, over: goal.over };
					enter('wind-up', now);
				}
				break;
			case 'wind-up':
				pose = { ...pose, pull: spring(elapsed(80)) };
				if (age >= 80) {
					goal = pointer ?? goal;
					enter(goal.over || goal.touch ? 'reach' : 'hover', now);
					due = now + wait(600, 1400);
				}
				break;
			case 'hover': {
				if (!pointer) break;
				if (now - moved >= 3000) {
					pointer = undefined;
					slow = true;
					enter('return', now);
					break;
				}
				if (now >= due || pointer.touch) {
					goal = pointer;
					enter('reach', now);
					break;
				}
				const t = spring(elapsed(230));
				const effort = Math.hypot(pointer.x, pointer.y) / upReach;
				const beat = now / (1 + effort * 0.5);
				const sway = (Math.sin(beat / 154) + 0.6 * Math.sin(beat / 85)) * (1 - 0.6 * effort);
				const lag = 1 - Math.exp(-(now - lastFrame) / 85);
				// A paw is about 40 units wide. Leave daylight between the pads and the tip.
				const curl = Math.max(0, 1 - Math.hypot(pointer.x, pointer.y) / 42);
				// Hover just outside her cheek when the pointer is over her face.
				const x = Math.max(19, pointer.x - 25) + 10 * curl + 2 * sway;
				const y =
					Math.min(-14, pointer.y + Math.min(-pointer.y * 0.55, 30 - 17 * effort)) +
					1.5 * Math.cos(beat / 165);
				const wrist = -154 + Math.atan2(x, 15 - y) * 40 + 4 * sway;
				pose = {
					...pose,
					x: age < 230 ? from.x + (x - from.x) * t + 30 * t * (1 - t) : pose.x + (x - pose.x) * lag,
					y:
						age < 230
							? from.y + (y - from.y) * t - 22 * (1 - from.extension) * t * (1 - t)
							: pose.y + (y - pose.y) * lag,
					wrist: pose.wrist + (wrist - pose.wrist) * lag,
					extension: from.extension + (1 - from.extension) * t,
					pull: from.pull * (1 - t)
				};
				break;
			}
			case 'reach': {
				const crossing = from.over !== goal.over;
				const t = spring(
					elapsed(crossing ? 160 : goal.over ? 120 : 120 + Math.hypot(goal.x, goal.y) * 0.35)
				);
				const hop = 4 * t * (1 - t);
				const y = from.y + (goal.y - from.y) * t - (goal.over && !crossing ? 15 : 2) * hop;
				const wrist = goal.over
					? Math.atan2(-goal.x, goal.y) * 42
					: -180 + Math.atan2(goal.x, -goal.y) * 35;
				pose = {
					...pose,
					x: from.x + (goal.x - from.x) * t,
					y,
					over: crossing && t < 1 ? y >= -10 : goal.over,
					wrist: from.wrist + (wrist - from.wrist) * t,
					recoil: from.recoil * (1 - t),
					extension: from.extension + (1 - from.extension) * t,
					pull: from.pull * (1 - t),
					pressure: goal.over ? Math.max(0, 1 - (1 - t) * 5) : from.pressure * (1 - t)
				};
				if (t === 1) {
					if (goal.over || goal.touch) {
						enter('hold', now);
						if (goal.touch) due = now + 600;
						else if (pointer && distance(pose, pointer) > grip) due = now + wait(60, 120);
					} else {
						enter('hover', now);
						double = !double && Math.random() < 0.22;
						due = now + (double ? 240 : wait(600, 1400));
					}
				}
				break;
			}
			case 'hold':
				if (now >= due && pointer) {
					if (goal.touch) {
						pointer = undefined;
						enter('return', now);
					} else {
						goal = pointer;
						enter('reach', now);
					}
				}
				break;
			case 'return': {
				const progress = elapsed(slow ? 750 : 210);
				const t = spring(progress);
				pose = {
					...from,
					x: from.x * (1 - t),
					y: from.y * (1 - t) - (from.over ? 45 : 0) * t * (1 - t),
					wrist: from.wrist * (1 - t),
					pressure: from.pressure * (1 - t) ** 4,
					recoil: slow ? 0 : Math.sin(Math.PI * progress) ** 2,
					extension: from.extension * (1 - t),
					pull: from.pull * (1 - t)
				};
				if (t === 1) {
					pose = rest;
					slow = false;
					enter('rest', now);
				}
			}
		}
		lastFrame = now;
		return pose;
	}

	return {
		aim,
		step,
		get sleepy() {
			return slow;
		},
		get underPaw() {
			return near && pose.over && phase !== 'rest' && !goal.touch;
		},
		get moving() {
			if (phase === 'hold') return !pointer || due !== Infinity;
			return phase !== 'rest' || !!pointer;
		}
	};
}
