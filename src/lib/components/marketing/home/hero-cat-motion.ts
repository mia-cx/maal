/** Resting paw centres and cloth edge in the 240 × 140 drawing. */
export const paws = [71, 167];
export const table = 119;
export const reach = 56;
const shoulderHeight = 16;
const armLength = 118;
export const upReach = shoulderHeight + armLength;

type Catch = 'single' | 'bottom' | 'top' | 'eyes';
type Target = { x: number; y: number; over: boolean; touch: boolean; catch: Catch };
type Phase = 'rest' | 'wind-up' | 'hover' | 'reach' | 'hold' | 'return';

const centre = (paws[0] + paws[1]) / 2;
const slapDelay = 80;
const squashTime = 120;
const resting = {
	x: 0,
	y: 0,
	paw: paws[1],
	over: false,
	extension: 0,
	pull: 0,
	pressure: 0,
	recoil: 0,
	wrist: 0,
	catch: 'single' as Catch,
	squash: 0
};
const wait = (min: number, max: number) => min + Math.random() * (max - min);
const distance = (a: typeof resting | Target, b: Target) => Math.hypot(a.x - b.x, a.y - b.y);

function effort({ x, y, extension, pull, recoil }: typeof resting) {
	const stretch = Math.max(0, -y / upReach);
	const sideways = Math.max(0, x - 20) / 98;
	const lean = extension - pull - recoil * 0.3;
	// Blend through the cloth edge instead of switching lift when the paw turns over.
	const down = Math.max(0, 1 + Math.min(0, y) / 30);
	const lift =
		19 * stretch +
		18 * sideways +
		8 * extension * down +
		11 * Math.min(1, sideways * 2) * (1 - down);
	return {
		lift,
		rise: lift - (3 * extension * y) / reach + recoil,
		x: lean + 23 * sideways - 16 * stretch,
		angle: lean * 2.5 - 6 * stretch + 6 * sideways,
		turn: 4 * sideways - 2 * extension,
		shift: 23 * sideways
	};
}

// A rounded maximum lets the higher paw take over without a corner at equal heights.
const higher = (a: number, b: number) => (a + b + Math.hypot(a - b, 2)) / 2 - 1;

/** Blend both shoulders in drawing space, independent of which paw catches first. */
export function stance(a: typeof resting, b: typeof resting) {
	const left = effort(a.paw === paws[0] ? a : b);
	const right = effort(a.paw === paws[0] ? b : a);
	const pull = Math.max(a.pull, b.pull);
	return {
		pull,
		extension: Math.max(a.extension, b.extension),
		headX: right.x - left.x,
		headY: -2 + 3 * pull - higher(left.rise, right.rise),
		angle: right.angle - left.angle,
		lift: higher(left.lift, right.lift),
		shift: right.shift - left.shift,
		turn: right.turn - left.turn
	};
}

// Critically damped step response, normalised to reach the final pose exactly.
function spring(t: number) {
	return (1 - (1 + 6 * t) * Math.exp(-6 * t)) / (1 - 7 * Math.exp(-6));
}

/** Aim at the white body for a single pat. The lower paw also covers the tail. */
export function pawOffset(pose: typeof resting, scale: number) {
	const unit = scale * pose.pressure;
	const side = pose.paw === paws[0] ? -1 : 1;
	const x = side * 5 * unit;
	const y = 9 * unit;
	if (pose.catch === 'bottom') return [side * 6 * unit, 12 * unit];
	if (pose.catch === 'top') return [x + 12 * pose.pressure, y - 6 * pose.pressure];
	return [x, y];
}

function canReach(x: number, y: number, height: number) {
	// The outer dishes come closer to the edge of the cloth than the centre dish.
	const depth = reach - Math.min(38, Math.max(0, x - 42));
	return Math.hypot(x, y + shoulderHeight) <= armLength && y >= -height && y <= depth;
}

function wristAngle(goal: Target) {
	if (goal.catch === 'eyes') return -195;
	if (goal.catch !== 'single') return 0;
	return goal.over ? Math.atan2(-goal.x, goal.y) * 42 : -180 + Math.atan2(goal.x, -goal.y) * 35;
}

/** The nearer paw pins the mouse first. The far paw lands across it a beat later. */
export function createPlay() {
	const arms = paws.map(createPaw);
	let lead = 1;
	let other = { ...resting, paw: paws[0] };
	return {
		release(now: number) {
			for (const arm of arms) arm.release(now);
		},
		aim(x: number, y: number, now: number, touch = false, height = upReach) {
			const nearest = x < centre ? 0 : 1;
			const dx = [paws[0] - x, x - paws[1]];
			const dy = y - table;
			// Above the chin each arm stays on its side, including during peekaboo.
			const chin = 82;
			const eyes = Math.abs(x - centre) <= 30 && y >= 28 && y <= chin;
			const reachable = dx.map(
				(d, i) => (i === nearest || eyes || y > chin) && canReach(d, dy, height)
			);
			if (reachable[nearest]) lead = nearest;
			const pair = reachable[0] && reachable[1];
			arms.forEach((arm, i) => {
				if (!reachable[i]) return arm.release(now);
				const kind = !pair ? 'single' : eyes ? 'eyes' : i === lead ? 'bottom' : 'top';
				arm.aim({ x: dx[i], y: dy, over: dy >= 0, touch, catch: kind }, now);
			});
		},
		step(now: number) {
			const bat = arms.some((arm) => arm.ready(now));
			other = arms[1 - lead].step(now, bat);
			return arms[lead].step(now, bat);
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

	function enter(next: Phase, now: number) {
		phase = next;
		started = now + (next === 'reach' && goal.catch === 'top' && !pose.pressure ? slapDelay : 0);
		from = pose;
		due = Infinity;
	}

	function release(now: number) {
		if (!pointer || pointer.touch) return;
		pointer = undefined;
		escaped = now + (pose.catch === 'top' ? 0 : 250);
	}

	function missed() {
		return pointer && (distance(goal, pointer) > 0 || pointer.catch !== goal.catch);
	}

	function retarget(now: number) {
		due = Math.min(due, now + (pose.catch === 'top' ? 0 : 70));
	}

	function aim(target: Target, now: number) {
		if (phase === 'hover' && pointer && distance(pointer, target) > 8) due = now;
		slow = false;
		pointer = target;
		escaped = Infinity;
		moved = now;
		if (phase === 'rest') return;
		if (phase === 'return' || target.over !== goal.over || (phase === 'hold' && target.touch)) {
			goal = target;
			enter('reach', now);
		} else if (phase === 'reach' && from.over !== goal.over) {
			// Follow the pointer through the edge instead of landing on the edge and hopping again.
			goal = target;
		} else if (phase === 'hold' && !goal.touch) {
			if (missed()) retarget(now);
			else if (goal.over) due = Infinity;
		}
	}

	function step(now: number, bat: boolean) {
		const age = now - started;
		const elapsed = (duration: number) => Math.min(1, age / duration);
		const bored = pointer && !pointer.touch && !pointer.over && now - moved >= 3000;
		if (phase !== 'return' && phase !== 'rest' && (now >= escaped || bored)) {
			pointer = undefined;
			slow = !!bored;
			enter('return', now);
			return pose;
		}
		if (age < 0) return pose;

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
				if (bat || pointer.touch) {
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
					pressure: from.pressure * (1 - t),
					pull: from.pull * (1 - t)
				};
				break;
			}
			case 'reach': {
				const crossing = from.over !== goal.over;
				const again = goal.catch === 'top' && from.pressure > 0;
				const raised = !goal.over && (goal.catch === 'single' || goal.catch === 'eyes');
				const duration = 120 + (raised ? Math.hypot(goal.x, goal.y) * 0.35 : 0);
				const t = spring(elapsed(again ? 260 : crossing ? 160 : duration));
				const hop = 4 * t * (1 - t);
				const peek = goal.catch === 'eyes';
				const targetX = peek ? -25 : goal.x;
				const targetY = peek ? 51 - table : goal.y;
				const y =
					from.y + (targetY - from.y) * t - (again ? 28 : goal.over && !crossing ? 15 : 2) * hop;
				pose = {
					...pose,
					catch: goal.catch,
					squash: 0,
					x: from.x + (targetX - from.x) * t,
					y,
					over: crossing && t < 1 ? y >= -10 : goal.over,
					wrist: from.wrist + (wristAngle(goal) - from.wrist) * t,
					recoil: from.recoil * (1 - t),
					extension: from.extension + (1 - from.extension) * t,
					pull: from.pull * (1 - t),
					pressure: peek ? 0 : Math.max(from.pressure * (1 - t) ** 3, 1 - (1 - t) * 3)
				};
				if (t === 1) {
					enter('hold', now);
					if (goal.touch) due = now + 600;
					else if (missed()) retarget(now);
					else if (!goal.over) due = now + (goal.catch === 'bottom' ? 390 : 230);
				}
				break;
			}
			case 'hold':
				if (goal.catch === 'top' && (age <= squashTime || pose.squash)) {
					pose = { ...pose, squash: age < squashTime ? Math.sin((Math.PI * age) / squashTime) : 0 };
				}
				if (now >= due && pointer) {
					if (goal.touch) {
						pointer = undefined;
						enter('return', now);
					} else if (!goal.over && !missed()) {
						enter('hover', now);
						double = !double && Math.random() < 0.22;
						due = now + (double ? 240 : wait(600, 1400));
					} else {
						goal = pointer;
						enter('reach', now);
					}
				}
				break;
			case 'return': {
				const progress = elapsed(slow ? 750 : 210);
				const t = spring(progress);
				// Bring a raised paw down around her cheek.
				const arc = Math.max(0, -from.y - 60) * Math.max(0, 1 - from.x / 30);
				pose = {
					...from,
					squash: 0,
					x: (from.x + 1.8 * arc * t * (1 - t)) * (1 - t),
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
		release,
		ready: (now: number) => phase === 'hover' && !!pointer && now >= due,
		step,
		get sleepy() {
			return slow;
		},
		get underPaw() {
			if (!pointer || pointer.touch || !pose.pressure || missed()) return false;
			return (
				phase === 'hold' || (phase === 'reach' && lastFrame > started && distance(pose, goal) < 12)
			);
		},
		get moving() {
			if (phase === 'hold')
				return (
					!pointer ||
					due !== Infinity ||
					(goal.catch === 'top' && (lastFrame - started < squashTime || pose.squash > 0))
				);
			return phase !== 'rest' || !!pointer;
		}
	};
}
