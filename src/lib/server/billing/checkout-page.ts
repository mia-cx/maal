import { createHash } from 'node:crypto';
import type Stripe from 'stripe';

import { subscriptionIsOpen } from '$lib/domain/billing/capability.js';

import { BillingConflictError } from './errors.js';
import type { BillingRepository } from './repository.js';
import { stripeId } from './subscriptions.js';
import { missingStripeResource } from './trial-maintenance.js';

type Page = Stripe.Checkout.Session;

/** Enough for a few requests at the same moment. Each one ends the page of the one before it. */
const MAX_ATTEMPTS = 4;

const readPage = async (stripe: Stripe, pageId: string): Promise<Page | null> => {
	try {
		return await stripe.checkout.sessions.retrieve(pageId);
	} catch (cause) {
		if (missingStripeResource(cause)) return null;
		throw cause;
	}
};

/**
 * Makes sure that nobody can pay on this page any more. Returns the plan someone already bought on it,
 * when that still runs. Stripe only ends an open page, and ends its unpaid subscription along with it:
 * https://docs.stripe.com/api/checkout/sessions/expire
 */
const endPage = async (stripe: Stripe, page: Page): Promise<Stripe.Subscription | null> => {
	let ended = page;
	if (page.status === 'open') {
		try {
			ended = await stripe.checkout.sessions.expire(page.id);
		} catch (cause) {
			// Someone may have paid just now, or another request ended it first.
			ended = await stripe.checkout.sessions.retrieve(page.id);
			if (ended.status === 'open') throw cause;
		}
	}
	const bought = ended.status === 'complete' ? stripeId(ended.subscription) : null;
	if (!bought) return null;
	const subscription = await stripe.subscriptions.retrieve(bought);
	return subscriptionIsOpen(subscription.status) ? subscription : null;
};

/** Ends the household's payment page, if it has one. Returns the plan someone already bought on it. */
export const endCheckoutPage = async (input: {
	stripe: Stripe;
	repository: BillingRepository;
	householdId: string;
}): Promise<Stripe.Subscription | null> => {
	const pageId = await input.repository.checkoutPage(input.householdId);
	const page = pageId && (await readPage(input.stripe, pageId));
	return page ? endPage(input.stripe, page) : null;
};

/**
 * Gives out the one payment page a household can have. D1 names that page, and a request only gives out
 * an address once D1 names its page, after it ended the page from before. So of two requests at the
 * same moment, one page stays. `isSame` tells whether someone can go on with the page there is.
 */
export const openCheckoutPage = async (input: {
	stripe: Stripe;
	repository: BillingRepository;
	householdId: string;
	idempotencyKey: string;
	isSame: (page: Page) => boolean;
	request: Stripe.Checkout.SessionCreateParams;
}): Promise<string | null> => {
	const { stripe, repository, householdId } = input;
	for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
		const currentId = await repository.checkoutPage(householdId);
		const current = currentId && (await readPage(stripe, currentId));
		if (current) {
			if (current.status === 'open' && input.isSame(current)) return current.url;
			if (await endPage(stripe, current)) throw new BillingConflictError('already_subscribed');
		}
		const page = await stripe.checkout.sessions.create(input.request, {
			// A retry after a lost response can change the language or the terms. Stripe only
			// accepts the same parameters for a key, and can replay a page that has since ended.
			idempotencyKey: createHash('sha256')
				.update(JSON.stringify([input.idempotencyKey, currentId, input.request]))
				.digest('hex')
		});
		if (await repository.replaceCheckoutPage(householdId, currentId, page.id)) return page.url;
		// Another request was first. Nobody has the address of this page, unless it is the same request.
		if ((await repository.checkoutPage(householdId)) !== page.id) await endPage(stripe, page);
	}
	throw new BillingConflictError('checkout_busy');
};
