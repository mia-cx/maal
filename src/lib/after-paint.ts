import { nextTask } from './next-task.js';

/**
 * Runs `work` once the browser has drawn what changed so far, so a tap or a key gets its answer
 * before something slow starts. Returns how to cancel it.
 */
export const afterPaint = (work: () => void): (() => void) => {
	let cancelled = false;
	// The frame draws the change, and the next task comes right after it, before other waiting work.
	const frame = requestAnimationFrame(async () => {
		await nextTask();
		if (!cancelled) work();
	});
	return () => {
		cancelled = true;
		cancelAnimationFrame(frame);
	};
};
