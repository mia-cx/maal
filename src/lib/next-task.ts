/** Lets the page draw and answer a tap or a key before the work that follows. */
export const nextTask = (): Promise<void> =>
	// `setTimeout` waits a second each time in a hidden tab, so it is only for browsers without the other.
	typeof scheduler !== 'undefined' && 'yield' in scheduler
		? scheduler.yield()
		: new Promise((resolve) => setTimeout(resolve));
