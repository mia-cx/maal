import { Data, Schema } from 'effect';

import type { AuthSlotRecord } from '$lib/client/local/records.js';
import { ReferralSummarySchema, type ReferralSummary } from '$lib/domain/referrals.js';

export class ReferralsUnavailable extends Data.TaggedError('ReferralsUnavailable')<{
	readonly status: number;
}> {}

const send = async (
	{ authSlotId }: Pick<AuthSlotRecord, 'authSlotId'>,
	method: 'GET' | 'POST'
): Promise<ReferralSummary> => {
	const response = await fetch(`/api/auth-slots/${encodeURIComponent(authSlotId)}/referrals`, {
		method,
		cache: 'no-store'
	});
	if (!response.ok) throw new ReferralsUnavailable({ status: response.status });
	return Schema.decodeUnknownSync(ReferralSummarySchema)(await response.json());
};

/** This person's invite link and who used it. */
export const readReferrals = (slot: Pick<AuthSlotRecord, 'authSlotId'>) => send(slot, 'GET');

/** Ends their link and answers with the new one. */
export const makeNewReferralLink = (slot: Pick<AuthSlotRecord, 'authSlotId'>) => send(slot, 'POST');
