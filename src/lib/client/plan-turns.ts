import type { MaalDatabase } from '$lib/client/local/database.js';

/**
 * Answers about a household's plan can arrive in another order than they were asked for, and an old
 * one must not undo a newer one: a household that just paid would stop syncing. So each request takes
 * a turn when it starts, and its answer is only stored when no later turn was stored before it.
 * Turns live as long as the page, which is also as long as a request does.
 */
let lastTurn = 0;
const storedTurns = new WeakMap<MaalDatabase, Map<string, number>>();

export const takePlanTurn = (): number => (lastTurn += 1);

/**
 * Whether what came from `turn` may be stored for this household. It then counts as stored. Call it
 * inside the transaction that writes the plan, so two answers can't both be first.
 */
export const claimPlanTurn = (
	database: MaalDatabase,
	householdId: string,
	turn: number
): boolean => {
	const stored = storedTurns.get(database) ?? new Map<string, number>();
	if ((stored.get(householdId) ?? 0) > turn) return false;
	storedTurns.set(database, stored.set(householdId, turn));
	return true;
};
