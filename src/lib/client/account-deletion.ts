import { Data, Schema } from 'effect';

import type { AuthSlotId } from '$lib/auth-slots/index.js';
import { projectAuthCallback } from '$lib/client/auth-slot-projection.js';
import type { MaalDatabase } from '$lib/client/local/database.js';
import { markProfileReauthRequired } from '$lib/client/local/profiles.js';
import type { AuthSlotRecord } from '$lib/client/local/records.js';
import {
	AccountDeletionBlockedSchema,
	AccountDeletionSchema,
	type AccountDeletionBlockReason
} from '$lib/domain/account-deletion.js';
import { getLocale } from '$lib/paraglide/runtime.js';

type Fetch = typeof globalThis.fetch;

export class AccountDeletionBlocked extends Data.TaggedError('AccountDeletionBlocked')<{
	readonly reason: AccountDeletionBlockReason;
	readonly households: readonly string[];
}> {}

export class AccountRequestFailed extends Data.TaggedError('AccountRequestFailed')<{
	/** `signIn` when the session ended, and `expired` when the account can no longer be restored. */
	readonly reason: 'signIn' | 'expired' | 'unavailable';
}> {}

const send = async (
	slot: AuthSlotRecord,
	method: 'POST' | 'PATCH',
	fetcher: Fetch
): Promise<unknown> => {
	const response = await fetcher(
		`/api/auth-slots/${encodeURIComponent(slot.authSlotId)}/account-deletion`,
		{ method }
	).catch(() => null);
	const body: unknown = await response?.json().catch(() => null);
	if (response?.ok) return body;
	if (response?.status === 401) throw new AccountRequestFailed({ reason: 'signIn' });
	if (response?.status !== 409) throw new AccountRequestFailed({ reason: 'unavailable' });
	const blocked = Schema.decodeUnknownOption(AccountDeletionBlockedSchema)(body);
	throw blocked._tag === 'Some'
		? new AccountDeletionBlocked(blocked.value.error)
		: new AccountRequestFailed({ reason: 'expired' });
};

/** Asks the server to delete the account, and stops this device's sync for it. */
export const requestAccountDeletion = async (
	database: MaalDatabase,
	slot: AuthSlotRecord,
	fetcher: Fetch = globalThis.fetch
): Promise<void> => {
	const { recoverableUntil } = Schema.decodeUnknownSync(AccountDeletionSchema)(
		await send(slot, 'POST', fetcher)
	);
	await markProfileReauthRequired(database, slot.authSlotId, {
		accountRecoverableUntil: recoverableUntil
	});
};

/** Cancels the deletion and signs this device back in, so sync resumes. */
export const restoreAccount = async (
	database: MaalDatabase,
	slot: AuthSlotRecord,
	fetcher: Fetch = globalThis.fetch
): Promise<void> => {
	await send(slot, 'PATCH', fetcher);
	await projectAuthCallback(
		database,
		{ authSlotId: slot.authSlotId as AuthSlotId, authStatus: 'authenticated' },
		{ fetcher }
	);
};

const list = new Intl.ListFormat('en', { type: 'conjunction' });

/** What the person reads when a request fails, naming what to do next. */
export const accountRequestMessage = (cause: unknown): string => {
	if (cause instanceof AccountDeletionBlocked) {
		const households = list.format(cause.households);
		return cause.reason === 'billing_owner_required'
			? `You pay for ${households}. Cancel the plan or transfer billing first.`
			: `You’re the only manager of ${households}. Make someone else a manager first.`;
	}
	if (cause instanceof AccountRequestFailed) {
		if (cause.reason === 'signIn') return 'You’re signed out. Sign in again, then retry.';
		if (cause.reason === 'expired') return 'This account can no longer be restored.';
	}
	return 'Maal can’t be reached. Check your connection and try again.';
};

export const formatDeletionDate = (date: Date): string =>
	date.toLocaleDateString(getLocale(), { dateStyle: 'long' });
