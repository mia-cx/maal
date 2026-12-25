<script lang="ts">
	import { resolve } from '$app/paths';
	import type { BillingPrice } from '$lib/domain/billing/contracts.js';
	import * as m from '$lib/paraglide/messages';
	import { getLocale } from '$lib/paraglide/runtime';

	/** The household prices from Stripe, one row each, with a link to subscribe. */
	let { pricing, signedIn = false }: { pricing: readonly BillingPrice[]; signedIn?: boolean } =
		$props();

	const money = ({ amountMinor, currency }: BillingPrice): string =>
		new Intl.NumberFormat(getLocale(), {
			style: 'currency',
			currency,
			minimumFractionDigits: amountMinor % 100 === 0 ? 0 : 2
		}).format(amountMinor / 100);
	const perInterval = {
		week: m.landing_per_week,
		month: m.landing_per_month,
		year: m.landing_per_year
	};
	const period = ({ interval, intervalCount }: BillingPrice): string => {
		if (intervalCount === 1) return perInterval[interval]();
		const length = { style: 'unit', unit: interval, unitDisplay: 'long' } as const;
		return m.landing_per_period({
			period: new Intl.NumberFormat(getLocale(), length).format(intervalCount)
		});
	};

	const subscribeHref = resolve('/subscribe');
	// Not `subscribeHref`: on the server that is a relative path, which sign-in does not accept.
	const loginHref = resolve('/auth/login?returnTo=%2Fsubscribe');
</script>

{#if pricing.length}
	<div class="mt-4 flex flex-wrap gap-x-10 gap-y-3">
		{#each pricing as price (price.id)}
			<p class="price">
				<strong>{money(price)}</strong>
				{period(price)}
			</p>
		{/each}
	</div>
{:else}
	<p class="mt-4 text-lg">{m.landing_prices_failed()}</p>
{/if}
<a
	class="mt-6 inline-flex min-h-13 items-center rounded-full bg-[var(--brand-salmon)] px-7 font-bold text-white"
	href={signedIn ? subscribeHref : loginHref}
	data-sveltekit-reload>{m.landing_subscribe()}</a
>

<style>
	.price {
		font-size: 1.0625rem;
	}
	.price strong {
		display: block;
		font-family: var(--font-display);
		font-size: clamp(2.5rem, 4.4vw, 4rem);
		letter-spacing: var(--tracking-display);
		line-height: 1.05;
	}
</style>
