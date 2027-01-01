import type Stripe from 'stripe';

import { subscriptionHasStarted } from '$lib/domain/billing/capability.js';
import { planPlace } from '$lib/domain/billing/plan-places.js';
import * as m from '$lib/paraglide/messages.js';
import { getLocale, type Locale } from '$lib/paraglide/runtime.js';

import { openCheckoutPage } from './checkout-page.js';
import { BillingConflictError } from './errors.js';
import { invoiceSettings, stripeLocale } from './invoice-settings.js';
import { requireMaalPrice } from './pricing.js';
import type { BillingRepository } from './repository.js';
import { openStripeSubscriptions, trialAvailability } from './subscriptions.js';

export const createMaalCheckout = async (input: {
	stripe: Stripe;
	repository: BillingRepository;
	productId: string;
	householdId: string;
	workosUserId: string;
	email: string;
	priceId: string;
	origin: string;
	/** What the browser says needed the plan. Only a known name reaches the return address. */
	from?: string;
	/** The language of the page they come from. Otherwise the one the request asks for. */
	locale?: Locale | undefined;
	idempotencyKey: string;
	/** See `BillingActor.refundsForgivenOn`. */
	refundsForgivenOn?: string | undefined;
	now: string;
}): Promise<{ url: string }> => {
	await requireMaalPrice(input.stripe, input.productId, input.priceId);
	const [existing, deletion] = await Promise.all([
		input.repository.subscription(input.householdId),
		input.repository.deletionRequest(input.householdId)
	]);
	if (deletion !== null && deletion.state !== 'recovered') {
		throw new BillingConflictError('household_deletion_pending');
	}

	// The customer goes with the account of the person it belonged to, and a late webhook can still
	// write it back. Its ID in the key keeps Stripe from answering with that same customer again.
	const customer = existing && (await input.stripe.customers.retrieve(existing.stripeCustomerId));
	const known = customer && !customer.deleted ? customer.id : null;
	// Stripe's page shows the email and card of its customer, so only the person who paid through a
	// customer before gets that one again.
	const customerId =
		known && existing?.subscriberUserId === input.workosUserId
			? known
			: (
					await input.stripe.customers.create(
						{
							email: input.email,
							metadata: { householdId: input.householdId, workosUserId: input.workosUserId }
						},
						{
							idempotencyKey: `maal-customer:${input.householdId}:${input.workosUserId}${customer ? `:${customer.id}` : ''}`
						}
					)
				).id;
	// Stripe, not the projection, decides: a lapsed subscription that Stripe still retries, or a
	// completed checkout whose webhook has not landed, must be paid or cancelled, never doubled. A first
	// payment that isn't made yet belongs to a payment page, which `openCheckoutPage` looks after.
	for (const id of new Set([customerId, known ?? customerId])) {
		const open = await openStripeSubscriptions(input.stripe, id);
		if (open.some(({ status }) => subscriptionHasStarted(status))) {
			throw new BillingConflictError('already_subscribed');
		}
	}
	// Only now, because a plan that still runs is not a new one. A page that was opened before the last
	// refund can still be paid: that plan runs like any other, so nobody pays for one they don't get.
	if (await input.repository.refusesNewPlan(input)) {
		throw new BillingConflictError('refunded_twice');
	}
	// The device may not know yet that a trial is possible. This runs after the Stripe check, so a
	// paid checkout whose webhook has not landed is never sent to a second plan.
	if (
		(await trialAvailability(
			input.repository,
			input.workosUserId,
			input.householdId,
			input.refundsForgivenOn
		)) === 'available'
	) {
		throw new BillingConflictError('trial_available');
	}
	const planPage = `${input.origin}/subscribe?from=${planPlace(input.from)}`;
	const successUrl = `${planPage}&billing=checkout-success`;
	const language = input.locale ?? getLocale();
	const locale = stripeLocale(language);
	// A retry can reuse the customer creation key after a language switch or a change to the terms.
	// Keep the translated words out of that request. Only update the customer who will pay.
	const settings = invoiceSettings(language, input.origin);
	if (
		!customer ||
		customer.deleted ||
		customer.id !== customerId ||
		customer.preferred_locales?.[0] !== locale ||
		customer.invoice_settings.footer !== settings.invoice_settings.footer
	) {
		await input.stripe.customers.update(customerId, settings);
	}
	const metadata = { householdId: input.householdId, workosUserId: input.workosUserId };
	const url = await openCheckoutPage({
		stripe: input.stripe,
		repository: input.repository,
		householdId: input.householdId,
		idempotencyKey: input.idempotencyKey,
		// Whoever closed the tab goes on where they were. Another person or price gets a new page.
		isSame: (page) =>
			page.customer === customerId &&
			page.metadata?.workosUserId === input.workosUserId &&
			page.metadata.priceId === input.priceId &&
			page.success_url === successUrl &&
			page.locale === locale,
		request: {
			mode: 'subscription',
			allow_promotion_codes: true,
			locale,
			// Stripe puts this right above its button.
			custom_text: {
				submit: {
					message: m
						.billing_terms({}, { locale: language })
						.replaceAll(']', `](${input.origin}/legal/terms)`)
				}
			},
			customer: customerId,
			client_reference_id: input.householdId,
			line_items: [{ price: input.priceId, quantity: 1 }],
			metadata: { ...metadata, priceId: input.priceId },
			subscription_data: { metadata },
			success_url: successUrl,
			cancel_url: planPage
		}
	});
	if (!url) throw new BillingCheckoutError();
	return { url };
};

export class BillingCheckoutError extends Error {
	readonly _tag = 'BillingCheckoutError';
	constructor() {
		super('Stripe did not return a checkout URL.');
	}
}
