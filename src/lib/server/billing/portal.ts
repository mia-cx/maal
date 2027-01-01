import type Stripe from 'stripe';

import type { BillingPortalPage } from '$lib/domain/billing/contracts.js';

import { requireOwnSubscription } from './plan-changes.js';
import type { BillingRepository } from './repository.js';

/** Marks the portal settings that Maal made itself, in their metadata. */
const WITHOUT_INVOICES = 'without_invoices';

/** The portal settings for a customer with someone else's invoices. Stripe keeps them after the first time. */
const portalWithoutInvoices = async (stripe: Stripe): Promise<string> => {
	const { data } = await stripe.billingPortal.configurations.list({ active: true, limit: 100 });
	const known = data.find(
		({ metadata, features }) =>
			metadata?.maal === WITHOUT_INVOICES && !features.invoice_history.enabled
	);
	if (known) return known.id;
	const created = await stripe.billingPortal.configurations.create({
		metadata: { maal: WITHOUT_INVOICES },
		features: {
			customer_update: { enabled: true, allowed_updates: ['name', 'email', 'address', 'phone'] },
			invoice_history: { enabled: false },
			payment_method_update: { enabled: true },
			subscription_cancel: { enabled: false },
			subscription_update: { enabled: false }
		}
	});
	return created.id;
};

/**
 * Opens Stripe's portal for payment methods and invoices. Its settings in Stripe must leave out
 * cancelling and switching, which have Maal's own rules (`docs/operations/staging-cutover.md`).
 *
 * A customer stays the same when someone else takes over the billing, and Stripe can't show a part of
 * its invoices. So when anyone else paid one, the portal shows none, and Maal gives out the person's own.
 */
export const createMaalPortal = async (input: {
	stripe: Stripe;
	repository: BillingRepository;
	householdId: string;
	workosUserId: string;
	origin: string;
}): Promise<BillingPortalPage> => {
	const { stripe, workosUserId } = input;
	const { stripeCustomerId: customer } = await requireOwnSubscription(
		input.repository,
		input.householdId,
		workosUserId
	);
	const invoices = (
		await stripe.invoices.list({ customer, limit: 100 }).autoPagingToArray({ limit: 10_000 })
	).filter(({ status }) => status !== 'draft');
	// Stripe copies the subscription's metadata, which names who pays, and never changes the copy.
	const own = invoices.filter(
		({ parent }) => parent?.subscription_details?.metadata?.workosUserId === workosUserId
	);
	const allTheirs = own.length === invoices.length;
	const { url } = await stripe.billingPortal.sessions.create({
		customer,
		return_url: `${input.origin}/subscribe?billing=returned`,
		...(allTheirs ? {} : { configuration: await portalWithoutInvoices(stripe) })
	});
	if (allTheirs) return { url };
	return {
		url,
		invoices: own.flatMap((invoice) =>
			invoice.hosted_invoice_url
				? [
						{
							url: invoice.hosted_invoice_url,
							createdAt: new Date(invoice.created * 1_000).toISOString() as `${string}Z`,
							amountMinor: invoice.total,
							currency: invoice.currency
						}
					]
				: []
		)
	};
};
