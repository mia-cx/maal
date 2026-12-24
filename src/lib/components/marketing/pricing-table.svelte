<script lang="ts">
	import { resolve } from '$app/paths';
	import type { BillingPrice, BillingPriceInterval } from '$lib/domain/billing/contracts.js';

	const labels = { week: 'Weekly', month: 'Monthly', year: 'Yearly' } as const;

	let {
		pricing,
		signedIn = false
	}: {
		pricing: BillingPrice[];
		signedIn?: boolean;
	} = $props();

	const money = (amount: number, currency: string): string =>
		new Intl.NumberFormat(undefined, {
			style: 'currency',
			currency,
			maximumFractionDigits: amount % 100 === 0 ? 0 : 2
		}).format(amount / 100);

	const intervalLabel = (interval: BillingPriceInterval, intervalCount: number): string => {
		const label = intervalCount === 1 ? interval : `${interval}s`;
		return intervalCount === 1 ? label : `${intervalCount} ${label}`;
	};

	const subscribeHref = resolve('/subscribe');
	const loginHref = resolve(`/auth/login?returnTo=${encodeURIComponent(subscribeHref)}`);
</script>

{#if pricing.length}
	{#each pricing as price (price.id)}
		<div class="rate">
			<strong>{labels[price.interval]}</strong>
			<span
				>{money(price.amountMinor, price.currency)} / {intervalLabel(
					price.interval,
					price.intervalCount
				)}</span
			>
			<a href={signedIn ? subscribeHref : loginHref}>Subscribe</a>
		</div>
	{/each}
{:else}
	<div class="rate">
		<span>Prices are temporarily unavailable.</span>
		<a href={signedIn ? subscribeHref : loginHref}>View subscription</a>
	</div>
{/if}

<style>
	.rate {
		display: flex;
		align-items: center;
		gap: 0.5rem 1rem;
		flex-wrap: wrap;
		border-top: 1px solid var(--border);
		padding-block: 1rem;
	}
	strong {
		min-width: 4.5rem;
	}
	a {
		display: inline-flex;
		justify-content: center;
		align-items: center;
		margin-left: auto;
		min-height: 2.75rem;
		padding-inline: 1.25rem;
		font-weight: 800;
		border-radius: 3rem;
		color: var(--background);
		background: var(--foreground);
	}
	a:hover {
		outline: 2px solid currentColor;
		outline-offset: -4px;
	}
</style>
