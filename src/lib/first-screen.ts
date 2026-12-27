/** For a page that never says it is ready, such as one that could not read its data. */
const LONGEST_WAIT_MS = 8_000;

let markShown = (): void => {};
const shown = new Promise<void>((resolve) => (markShown = resolve));

/** Call it when the first screen is there, with everything that answers to a tap on it. */
export const firstScreenShown = (): void => markShown();

/**
 * Resolves once the first screen is there and the page has a quiet moment. The rest of the app waits
 * for this, so that it doesn't slow the first screen down on a small computer.
 */
export const afterFirstScreen = async (): Promise<void> => {
	await Promise.race([shown, new Promise((resolve) => setTimeout(resolve, LONGEST_WAIT_MS))]);
	await new Promise<void>((resolve) => {
		if ('requestIdleCallback' in window) requestIdleCallback(() => resolve(), { timeout: 1_000 });
		else setTimeout(resolve);
	});
};
