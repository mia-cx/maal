/** Resting paw centres and cloth edge in the 240 × 140 drawing. */
export const paws = [71, 167];
export const table = 119;
export const reach = 56;

type Target = { x: number; y: number; paw: number; over: boolean; touch: boolean };
type Phase = 'rest' | 'wind-up' | 'hover' | 'reach' | 'hold' | 'return';

const grip = 5;
const rest = {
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
const distance = (a: typeof rest | Target, b: Target) => Math.hypot(a.x - b.x, a.y - b.y);
// Critically damped step response, normalised so the paw lands exactly on the tip.
function spring(t: number) {
	return (1 - (1 + 6 * t) * Math.exp(-6 * t)) / (1 - 7 * Math.exp(-6));
}

/** Feed pointer positions in drawing units and sample the right paw, mirrored for the left. */
export function createPlay() {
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

	function enter(next: Phase, now: number) {
		phase = next;
		started = now;
		from = pose;
		due = Infinity;
	}

	function aim(x: number, y: number, now: number, touch = false) {
		const left = x < 119;
		const paw = left ? paws[0] : paws[1];
		const target = { x: (x - paw) * (left ? -1 : 1), y: y - table, paw, over: y >= table, touch };
		if (Math.hypot(target.x, target.y) > reach) {
			if (pointer && !pointer.touch) {
				pointer = undefined;
				escaped = now + 250;
			}
			return;
		}
		if (phase === 'hover' && pointer && distance(pointer, target) > 8) due = now;
		if (slow) {
			slow = false;
			enter('return', now);
		}
		pointer = target;
		escaped = Infinity;
		moved = now;
		if (phase === 'hold' && !goal.touch) {
			due = distance(pose, target) > grip ? Math.min(due, now + wait(60, 120)) : Infinity;
		}
	}

	function step(now: number) {
		const age = now - started;
		const elapsed = (duration: number) => Math.min(1, age / duration);
		const switchPaw = pointer && (pointer.paw !== pose.paw || pointer.over !== pose.over);
		if (phase !== 'return' && phase !== 'rest' && (switchPaw || now >= escaped)) {
			enter('return', now);
			return pose;
		}

		switch (phase) {
			case 'rest':
				if (pointer) {
					goal = pointer;
					pose = { ...rest, paw: goal.paw, over: goal.over };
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
				const sway = Math.sin(now / 154) + 0.6 * Math.sin(now / 85);
				const lag = 1 - Math.exp(-(now - lastFrame) / 85);
				// A paw is about 40 units wide. Leave daylight between the pads and the tip.
				const curl = Math.max(0, 1 - Math.hypot(pointer.x, pointer.y) / 42);
				const x = pointer.x * 0.45 + 26 * curl + 2 * sway;
				const y = Math.min(-14, pointer.y * 0.45) + 1.5 * Math.cos(now / 165);
				const wrist = -154 + Math.atan2(x, 15 - y) * 40 + 4 * sway;
				pose = {
					...pose,
					x: age < 230 ? from.x + (x - from.x) * t + 30 * t * (1 - t) : pose.x + (x - pose.x) * lag,
					y: age < 230 ? from.y + (y - from.y) * t - 22 * t * (1 - t) : pose.y + (y - pose.y) * lag,
					wrist: pose.wrist + (wrist - pose.wrist) * lag,
					extension: from.extension + (1 - from.extension) * t,
					pull: from.pull * (1 - t)
				};
				break;
			}
			case 'reach': {
				const t = spring(elapsed(120));
				const hop = 4 * t * (1 - t);
				const wrist = goal.over
					? Math.atan2(-goal.x, goal.y) * 42
					: -180 + Math.atan2(goal.x, -goal.y) * 35;
				pose = {
					...pose,
					x: from.x + (goal.x - from.x) * t,
					y: from.y + (goal.y - from.y) * t - (goal.over ? 15 : 3) * hop,
					wrist: from.wrist + (wrist - from.wrist) * t,
					extension: from.extension + (1 - from.extension) * t,
					pull: from.pull * (1 - t),
					pressure: goal.over ? Math.max(0, 1 - (1 - t) * 5) : 0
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
		get caught() {
			return (
				phase === 'hold' &&
				!!pointer &&
				!pointer.touch &&
				pointer.over &&
				pointer.paw === pose.paw &&
				distance(pose, pointer) <= grip
			);
		},
		get moving() {
			if (phase === 'hold')
				return (
					!pointer || due !== Infinity || pointer.paw !== pose.paw || pointer.over !== pose.over
				);
			return phase !== 'rest' || !!pointer;
		}
	};
}
