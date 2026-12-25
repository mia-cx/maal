/** When a deleted account can no longer be restored. */
export interface PendingAccountDeletion {
	readonly recoverableUntil: string;
}

/** The pending deletion that blocks this person's remote access, or null when there is none. */
export const pendingAccountDeletion = async (
	database: D1Database,
	workosUserId: string
): Promise<PendingAccountDeletion | null> => {
	const row = await database
		.prepare('SELECT recoverable_until FROM account_deletion_requests WHERE workos_user_id = ?')
		.bind(workosUserId)
		.first<{ recoverable_until: string }>();
	return row ? { recoverableUntil: row.recoverable_until } : null;
};
