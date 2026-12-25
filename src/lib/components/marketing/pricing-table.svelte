<script lang="ts">
	import { resolve } from '$app/paths';
	import type { BillingPrice } from '$lib/domain/billing/contracts.js';

	/** The household prices from Stripe, one row each, with a link to subscribe. */
	let { pricing }: { pricing: BillingPrice[] } = $props();

	const money = ({ amountMinor, currency }: BillingPrice): string =>
		new Intl.NumberFormat('en', {
			style: 'currency',
			currency,
			minimumFractionDigits: amountMinor % 100 === 0 ? 0 : 2
		}).format(amountMinor / 100);
	const period = ({ interval, intervalCount }: BillingPrice): string =>
		intervalCount === 1 ? `a ${interval}` : `every ${intervalCount} ${interval}s`;

	const subscribeHref = resolve(
		`/auth/login?returnTo=${encodeURIComponent('/subscribe')}` as '/auth/login'
	);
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
	<p class="mt-4 text-lg">We couldn't load the prices. Reload the page to try again.</p>
{/if}
<a
	class="mt-6 inline-flex min-h-13 items-center rounded-full bg-[var(--brand-salmon)] px-7 font-bold text-white"
	href={subscribeHref}
	data-sveltekit-reload>Start a subscription</a
>

<style>
	.price {
		font-size: 1.0625rem;
	}
	.price strong {
		display: block;
		font-family: var(--font-display);
		font-size: clamp(2.5rem, 4.4vw, 4rem);
		letter-spacing: -0.04em;
		line-height: 1.05;
	}
</style>
