/** A row can hold a whole recipe, and D1 stops a query after 30 seconds. */
export const BATCH_SIZE = 1_000;

export interface CleanupStep {
	readonly name: string;
	/** Runs one batch, complete in itself, and returns whether there can be more. */
	readonly run: () => Promise<boolean>;
}

/**
 * Runs each step until it is done, within a time and a number of batches: a cron run gets 15 minutes
 * and 10,000 queries for all of the maintenance. A step that fails is logged and never holds up the
 * ones after it. Returns false when something is left for the next night.
 */
export const runInBatches = async (
	steps: readonly CleanupStep[],
	limits: { readonly minutes: number; readonly batches: number }
): Promise<boolean> => {
	const deadline = Date.now() + limits.minutes * 60_000;
	let batches = 0;
	let complete = true;
	for (const { name, run } of steps) {
		try {
			do {
				if (batches >= limits.batches || Date.now() >= deadline) return false;
				batches += 1;
			} while (await run());
		} catch (cause) {
			complete = false;
			console.error(
				JSON.stringify({
					event: 'cleanup_step_failed',
					step: name,
					error: cause instanceof Error ? cause.name : 'UnknownError'
				})
			);
		}
	}
	return complete;
};
