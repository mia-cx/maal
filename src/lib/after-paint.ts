/**
 * Runs `work` once the browser has drawn what changed so far, so a tap or a key gets its answer
 * before something slow starts. Returns how to cancel it.
 */
export const afterPaint = (work: () => void): (() => void) => {
	let timer: ReturnType<typeof setTimeout> | undefined;
	// The frame draws the change, and a timer started inside it runs after that.
	const frame = requestAnimationFrame(() => (timer = setTimeout(work)));
	return () => {
		cancelAnimationFrame(frame);
		clearTimeout(timer);
	};
};
