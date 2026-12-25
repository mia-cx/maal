import { createSubscriber } from 'svelte/reactivity';

/**
 * Call it in a `$derived` to compute that again every minute. All cards on the page share one timer,
 * which stops with the last of them.
 */
export const everyMinute = createSubscriber((update) => {
	const timer = setInterval(update, 60_000);
	return () => clearInterval(timer);
});
