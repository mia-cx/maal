import { Schema } from 'effect';

import { UtcInstantSchema } from '$lib/domain/contracts/primitives.js';

/** The error code of every remote request made for an account that is being deleted. */
export const ACCOUNT_DELETION_PENDING = 'account_deletion_pending';

export const AccountDeletionSchema = Schema.Struct({ recoverableUntil: UtcInstantSchema });
export type AccountDeletion = typeof AccountDeletionSchema.Type;

const AccountDeletionBlockReasonSchema = Schema.Literal('billing_owner_required', 'last_admin');
export type AccountDeletionBlockReason = typeof AccountDeletionBlockReasonSchema.Type;

export const AccountDeletionBlockedSchema = Schema.Struct({
	error: Schema.Struct({
		_tag: Schema.Literal('AccountDeletionBlocked'),
		reason: AccountDeletionBlockReasonSchema,
		households: Schema.Array(Schema.String)
	})
});
