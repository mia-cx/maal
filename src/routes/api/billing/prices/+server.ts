import { json } from '@sveltejs/kit';
import { eq } from 'drizzle-orm';
import { Schema } from 'effect';

import { BillingPriceSchema, type BillingPrice } from '$lib/domain/billing/contracts.js';
import {
	BillingConfigurationError,
	billingErrorResponse,
	createStripeClient,
	listMaalPrices,
	stripeProductId
} from '$lib/server/billing/index.js';
import { getDb } from '$lib/server/db/index.js';
import { publicPrices } from '$lib/server/db/schema/index.js';
import type { RequestHandler } from './$types';

interface KnownPrices {
	readonly prices: readonly BillingPrice[];
	readonly refreshedAt: number;
}

/** A changed price shows within this time and one visit, for as long as someone visits. */
const FRESH_MS = 5 * 60_000;
/** One Worker instance asks Stripe at most this often, also when Stripe keeps failing. */
const ASK_AGAIN_MS = 60_000;
/** Only the first visitor ever waits for this, and a slow Stripe may only cost them a moment. */
const STRIPE_LIMITS = { timeout: 2_000, maxNetworkRetries: 0 };

const decodePrices = Schema.decodeUnknownSync(Schema.NonEmptyArray(BillingPriceSchema));

/** Kept per Worker instance. The database has them for an instance that just started. */
let known: KnownPrices | null = null;
let askAgainAt = 0;
let asking: Promise<readonly BillingPrice[]> | null = null;

const isFresh = ({ refreshedAt }: KnownPrices): boolean => Date.now() - refreshedAt < FRESH_MS;

/** Null without usable prices. Then Stripe answers, as it did before there was a database. */
const readStored = async (env: Env | undefined, productId: string): Promise<KnownPrices | null> => {
	if (!env?.DB) return null;
	try {
		const [row] = await getDb(env.DB)
			.select()
			.from(publicPrices)
			.where(eq(publicPrices.stripeProductId, productId));
		return row
			? { prices: decodePrices(row.prices), refreshedAt: Date.parse(row.refreshedAt) }
			: null;
	} catch (cause) {
		console.error('Failed to read the stored prices', cause);
		return null;
	}
};

/** Asks Stripe, and keeps the answer unless it has no price to show. */
const askStripe = async (
	env: Env | undefined,
	productId: string
): Promise<readonly BillingPrice[]> => {
	const all = await listMaalPrices(createStripeClient(env), productId, STRIPE_LIMITS);
	// The homepage says "per week", "per month" or "per year", so it can't show "every 2 months".
	const prices = all.filter(({ intervalCount }) => intervalCount === 1);
	if (prices.length === 0) return prices;
	known = { prices, refreshedAt: Date.now() };
	if (env?.DB) {
		const row = { prices, refreshedAt: new Date(known.refreshedAt).toISOString() };
		await getDb(env.DB)
			.insert(publicPrices)
			.values({ stripeProductId: productId, ...row })
			.onConflictDoUpdate({ target: publicPrices.stripeProductId, set: row })
			.catch((cause) => console.error('Failed to store the prices', cause));
	}
	return prices;
};

/**
 * What Stripe says while there are no prices yet. Everyone who comes at the same time shares one
 * question, and an error or an empty answer counts for everyone until it is time to ask again.
 */
const firstAnswer = (
	env: Env | undefined,
	productId: string,
	ctx: Pick<ExecutionContext, 'waitUntil'> | undefined
): Promise<readonly BillingPrice[]> => {
	if (!asking || Date.now() >= askAgainAt) {
		askAgainAt = Date.now() + ASK_AGAIN_MS;
		asking = askStripe(env, productId);
		// The others still wait for it when the visitor who asked leaves.
		ctx?.waitUntil(asking.catch(() => {}));
	}
	return asking;
};

/** Another instance may have asked Stripe already. */
const refresh = async (env: Env | undefined, productId: string): Promise<void> => {
	const stored = await readStored(env, productId);
	if (stored && isFresh(stored)) known = stored;
	else await askStripe(env, productId);
};

/**
 * The public prices, for visitors who are not signed in. The homepage waits for this answer, so it
 * is the last known one, and a refresh follows after the response.
 */
export const GET: RequestHandler = async ({ platform }) => {
	const env = platform?.env;
	try {
		const productId = stripeProductId(env);
		if (!known) {
			const stored = await readStored(env, productId);
			// Someone else's answer can be here by now, and it is newer.
			known ??= stored;
		}
		if (!known) return json(await firstAnswer(env, productId, platform?.ctx));
		if (!isFresh(known) && Date.now() >= askAgainAt) {
			askAgainAt = Date.now() + ASK_AGAIN_MS;
			platform?.ctx.waitUntil(
				refresh(env, productId).catch((cause) => {
					console.error('Failed to refresh public prices', cause);
				})
			);
		}
		return json(known.prices);
	} catch (cause) {
		if (!(cause instanceof BillingConfigurationError))
			console.error('Failed to load public prices', cause);
		return billingErrorResponse(cause);
	}
};
