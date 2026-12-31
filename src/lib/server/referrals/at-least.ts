/** Longer than WorkOS usually takes to send an invitation. */
const ANSWER_MS = 1_200;

/**
 * Answers after a fixed time, unless the work takes longer. WorkOS refuses an address with an account
 * sooner than it sends an invitation, and the wait must not tell which of the two happened.
 */
export const atLeast = async <A>(work: Promise<A>): Promise<A> => {
	const [outcome] = await Promise.allSettled([
		work,
		new Promise((resolve) => setTimeout(resolve, ANSWER_MS))
	]);
	if (outcome.status === 'rejected') throw outcome.reason;
	return outcome.value;
};
