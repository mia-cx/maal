import { Schema } from 'effect';

/** How many people someone can let in through their personal link. */
export const PERSONAL_PLACES = 5;

/**
 * How many people without an account someone can let in through all their household links together. An
 * invite can allow 100 uses or any number, so without this a household would open sign-up to everyone.
 */
export const HOUSEHOLD_PLACES = 10;

/** How long an emailed invitation works. It holds a place for that long. */
export const INVITATION_DAYS = 3;

/** What someone sees about their own personal link. */
export const ReferralSummarySchema = Schema.Struct({
	code: Schema.String,
	/** Who signed up, oldest first. Null when Maal knows no name for them, or their account is gone. */
	joined: Schema.Array(Schema.NullOr(Schema.String)),
	/** How many invitations nobody used yet. Each holds a place. */
	waiting: Schema.Number
});
export type ReferralSummary = typeof ReferralSummarySchema.Type;
