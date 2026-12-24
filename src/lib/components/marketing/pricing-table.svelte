<script lang="ts">
	import { resolve } from '$app/paths';
	import type { BillingPrice } from '$lib/domain/billing/contracts.js';
	import * as m from '$lib/paraglide/messages';
	import { getLocale } from '$lib/paraglide/runtime';

	let { pricing, signedIn = false }: { pricing: readonly BillingPrice[]; signedIn?: boolean } =
		$props();

	const perInterval = {
		week: m.landing_price_week,
		month: m.landing_price_month,
		year: m.landing_price_year
	} as const;

	// The page's locale, not the runtime's: the server and the browser must print the same price.
	const money = (amount: number, currency: string): string =>
		new Intl.NumberFormat(getLocale(), {
			style: 'currency',
			currency,
			minimumFractionDigits: amount % 100 === 0 ? 0 : 2,
			maximumFractionDigits: amount % 100 === 0 ? 0 : 2
		}).format(amount / 100);

	const subscribeHref = resolve('/subscribe');
	// Not `subscribeHref`: on the server that is a relative path, which sign-in does not accept.
	const loginHref = resolve('/auth/login?returnTo=%2Fsubscribe');
</script>

{#if pricing.length}
	<ul>
		{#each pricing as price (price.id)}
			<li>
				{perInterval[price.interval]({ price: money(price.amountMinor, price.currency) })}
			</li>
		{/each}
	</ul>
	<a href={signedIn ? subscribeHref : loginHref} data-sveltekit-reload>{m.landing_subscribe()}</a>
{:else}
	<p>{m.landing_prices_unavailable()}</p>
{/if}

<style>
	ul {
		margin-block: 1rem;
		font-weight: 700;
		font-variant-numeric: tabular-nums;
	}
	a {
		display: inline-flex;
		align-items: center;
		min-height: 2.75rem;
		padding: 0.75rem 1rem;
		border: 1px solid var(--ink);
		border-radius: 0.65rem;
		font-size: 0.92rem;
		font-weight: 700;
		line-height: 1.25;
	}
	a:hover,
	a:focus-visible {
		background: #fce9de;
	}
	p {
		margin-top: 1rem;
	}
</style>
