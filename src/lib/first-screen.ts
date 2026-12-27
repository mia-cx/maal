/** For a page that never says it is ready. */
const LONGEST_WAIT_MS = 3_000;

let markShown = (): void => {};
const shown = new Promise<void>((resolve) => (markShown = resolve));

/** Call it when the first thing someone came for is on screen. */
export const firstScreenShown = (): void => markShown();

/**
 * Resolves once the first screen is there and the page has a quiet moment. Everything someone can't
 * see yet waits for this, so that it doesn't slow the first screen down on a small computer.
 */
export const afterFirstScreen = async (): Promise<void> => {
	await Promise.race([shown, new Promise((resolve) => setTimeout(resolve, LONGEST_WAIT_MS))]);
	await new Promise<void>((resolve) => {
		if ('requestIdleCallback' in window) requestIdleCallback(() => resolve(), { timeout: 1_000 });
		else setTimeout(resolve);
	});
};

/** Starts work after the first screen. Returns what stops it, also when it never started. */
export const startAfterFirstScreen = (start: () => () => void): (() => void) => {
	let stop = (): void => {};
	let stopped = false;
	void afterFirstScreen().then(() => {
		if (!stopped) stop = start();
	});
	return () => {
		stopped = true;
		stop();
	};
};
