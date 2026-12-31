import { Schema } from 'effect';

import { UtcInstantSchema } from '$lib/domain/contracts/primitives.js';
import { locales } from '$lib/paraglide/runtime.js';

import { PlanGrantSchema } from './grants.js';

export const stripeSubscriptionStatusValues = [
	'incomplete',
	'incomplete_expired',
	'trialing',
	'active',
	'past_due',
	'canceled',
	'unpaid',
	'paused'
] as const;

export const StripeSubscriptionStatusSchema = Schema.Literal(...stripeSubscriptionStatusValues);
export type StripeSubscriptionStatus = typeof StripeSubscriptionStatusSchema.Type;

export const BillingCapabilityStateSchema = Schema.Literal('enabled', 'grace', 'disabled');
export type BillingCapabilityState = typeof BillingCapabilityStateSchema.Type;

export const BillingCapabilitySchema = Schema.Struct({
	householdId: Schema.String,
	state: BillingCapabilityStateSchema,
	stripeStatus: Schema.NullOr(StripeSubscriptionStatusSchema),
	subscriberUserId: Schema.NullOr(Schema.String),
	stripePriceId: Schema.NullOr(Schema.String),
	currentPeriodEnd: Schema.NullOr(UtcInstantSchema),
	interruptionStartedAt: Schema.NullOr(UtcInstantSchema),
	graceUntil: Schema.NullOr(UtcInstantSchema),
	validUntil: Schema.NullOr(UtcInstantSchema),
	cancelAtPeriodEnd: Schema.Boolean,
	/** The price that starts when the paid period ends; left out when no switch is planned. */
	scheduledPriceId: Schema.optional(Schema.String),
	/** Until when the payer can withdraw. Left out before the first payment. See `withdrawal.ts`. */
	withdrawalUntil: Schema.optional(UtcInstantSchema),
	stale: Schema.Boolean,
	source: Schema.Literal('stripe-d1')
});
export type BillingCapability = typeof BillingCapabilitySchema.Type;

export const BillingPriceIntervalSchema = Schema.Literal('week', 'month', 'year');
export type BillingPriceInterval = typeof BillingPriceIntervalSchema.Type;

/** What a plan costs, and how often. */
const PlanPriceSchema = Schema.Struct({
	amountMinor: Schema.NonNegativeInt,
	currency: Schema.String,
	interval: BillingPriceIntervalSchema,
	intervalCount: Schema.Number.pipe(Schema.int(), Schema.positive())
});
export type PlanPrice = typeof PlanPriceSchema.Type;

/** A price that is on sale. */
export const BillingPriceSchema = Schema.Struct({
	id: Schema.String,
	lookupKey: Schema.String,
	...PlanPriceSchema.fields
});
export type BillingPrice = typeof BillingPriceSchema.Type;

const RefundSchema = Schema.Struct({
	amountMinor: Schema.NonNegativeInt,
	currency: Schema.String
});
export type Refund = typeof RefundSchema.Type;

export const BillingProjectionEnvelopeSchema = Schema.Struct({
	schemaVersion: Schema.Literal(1),
	capability: BillingCapabilitySchema,
	/** The WorkOS grant the person asking has in this household; left out when there is none. */
	planGrant: Schema.optional(PlanGrantSchema),
	prices: Schema.Array(BillingPriceSchema),
	/** What the running trial costs after it, when `prices` no longer has that. Left out otherwise. */
	runningPrice: Schema.optional(PlanPriceSchema),
	trialAvailable: Schema.Boolean,
	trialUnavailableReason: Schema.NullOr(
		Schema.Literal('user_already_claimed', 'household_already_claimed', 'already_subscribed')
	),
	/** They or this household got their money back twice, so no new plan starts. Left out otherwise. */
	newPlanRefused: Schema.optional(Schema.Boolean),
	/** What they paid while the household already had the plan it has now. Left out otherwise. */
	paidBack: Schema.optional(RefundSchema),
	refreshedAt: UtcInstantSchema
});
export type BillingProjectionEnvelope = typeof BillingProjectionEnvelopeSchema.Type;

export const BillingHouseholdRequestSchema = Schema.Struct({
	householdId: Schema.String.pipe(Schema.minLength(1))
});
export const BillingCheckoutRequestSchema = Schema.Struct({
	...BillingHouseholdRequestSchema.fields,
	priceId: Schema.String.pipe(Schema.minLength(1)),
	/** The name of the place that needed the plan. See `plan-places.ts`. */
	from: Schema.optional(Schema.String),
	/** The language of the page they come from, for the payment page. */
	locale: Schema.optional(Schema.Literal(...locales)),
	idempotencyKey: Schema.String.pipe(Schema.minLength(8), Schema.maxLength(200))
});
export const BillingTrialRequestSchema = Schema.Struct({
	...BillingHouseholdRequestSchema.fields,
	priceId: Schema.optional(Schema.String.pipe(Schema.minLength(1)))
});
export const BillingSwitchRequestSchema = Schema.Struct({
	...BillingHouseholdRequestSchema.fields,
	priceId: Schema.String.pipe(Schema.minLength(1))
});
export const BillingCancellationRequestSchema = Schema.Struct({
	...BillingHouseholdRequestSchema.fields,
	/** `false` takes the cancellation back. */
	cancel: Schema.Boolean
});
/** What someone who withdrew gets back, or `null` when they paid nothing. */
export const WithdrawalReceiptSchema = Schema.Struct({
	submittedAt: UtcInstantSchema,
	refund: Schema.NullOr(RefundSchema)
});
export type WithdrawalReceipt = typeof WithdrawalReceiptSchema.Type;
/** Plans someone pays for and can withdraw from, when nothing brings them to the plan page. */
export const PlansOutOfReachSchema = Schema.Struct({
	plans: Schema.Array(
		Schema.Struct({
			householdId: Schema.String,
			householdName: Schema.String,
			stripeStatus: StripeSubscriptionStatusSchema,
			withdrawalUntil: Schema.optional(UtcInstantSchema)
		})
	)
});
export type PlansOutOfReach = typeof PlansOutOfReachSchema.Type;
export const BillingPortalPageSchema = Schema.Struct({
	url: Schema.String,
	/** Their own invoices, when Stripe's page leaves them out because someone else paid there before. */
	invoices: Schema.optional(
		Schema.Array(
			Schema.Struct({
				url: Schema.String,
				createdAt: UtcInstantSchema,
				amountMinor: Schema.Int,
				currency: Schema.String
			})
		)
	)
});
export type BillingPortalPage = typeof BillingPortalPageSchema.Type;
export const BillingTransferRequestSchema = Schema.Struct({
	...BillingHouseholdRequestSchema.fields,
	newSubscriberUserId: Schema.String.pipe(Schema.minLength(1))
});
