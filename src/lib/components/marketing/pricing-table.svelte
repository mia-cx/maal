<script lang="ts">
	import { resolve } from '$app/paths';
	import type { BillingPrice, BillingPriceInterval } from '$lib/domain/billing/contracts.js';

	const labels = { week: 'Weekly', month: 'Monthly', year: 'Yearly' } as const;

	let {
		pricing,
		signedIn = false,
		brand = '#fe7156'
	}: {
		pricing: BillingPrice[];
		signedIn?: boolean;
		brand?: string;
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

	const planUseCase = (label: string): string => {
		if (label === 'Weekly') return 'Try household sync without committing to a full month.';
		if (label === 'Yearly') return 'For households where weekly meal planning is staying.';
		return 'The steady rhythm for shared meal planning and MCP access.';
	};

	const subscribeHref = resolve('/subscribe');
	const loginHref = resolve(`/auth/login?returnTo=${encodeURIComponent(subscribeHref)}`);
	const ctaHref = $derived(signedIn ? subscribeHref : loginHref);
</script>

{#if pricing.length}
	<div class="grid gap-5 md:grid-cols-3">
		{#each pricing as price (price.id)}
			{@const label = labels[price.interval]}
			{@const bestValue = price.interval === 'year'}
			<div
				class={[
					'flex flex-col justify-between rounded-2xl border bg-card p-6 shadow-[var(--card-shadow)] transition-[border-color,box-shadow] duration-[var(--duration-fast)]',
					bestValue ? 'border-[var(--brand)]' : 'border-border'
				]}
				style={`--brand:${brand}`}
			>
				<div>
					<div class="flex items-center justify-between gap-3">
						<h3 class="text-xl tracking-[-0.02em] text-foreground">{label}</h3>
						{#if bestValue}
							<span
								class="rounded-full bg-[var(--brand)] px-2.5 py-1 text-[0.7rem] leading-none font-bold text-white"
							>
								Best value
							</span>
						{/if}
					</div>
					<p class="mt-5 flex items-baseline gap-1.5">
						<span
							class="font-display text-3xl font-bold tracking-[-0.03em] text-foreground tabular-nums"
						>
							{money(price.amountMinor, price.currency)}
						</span>
						<span class="text-sm text-muted-foreground">
							/ {intervalLabel(price.interval, price.intervalCount)}
						</span>
					</p>
					<p class="mt-3 min-h-12 text-sm leading-relaxed text-muted-foreground">
						{planUseCase(label)}
					</p>
				</div>

				<div class="mt-6">
					<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -->
					<a
						href={ctaHref}
						class="inline-flex h-11 w-full items-center justify-center rounded-xl bg-[var(--brand)] px-4 text-sm font-bold text-white transition-[transform,box-shadow] duration-[var(--duration-fast)] ease-[var(--ease-smooth-out)] hover:-translate-y-0.5 hover:shadow-[0_10px_24px_-8px_rgb(254_113_86_/_0.55)]"
					>
						Start subscription
					</a>
				</div>
			</div>
		{/each}
	</div>
{:else}
	<div
		class="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-border bg-card p-6"
	>
		<p class="max-w-xl text-sm leading-relaxed text-muted-foreground">
			Live household subscription prices load directly from Stripe when billing is configured.
			Planning on one device is free offline today.
		</p>
		<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -->
		<a
			href={ctaHref}
			class="inline-flex h-10 shrink-0 items-center justify-center rounded-xl bg-[var(--brand-salmon)] px-5 text-sm font-bold text-white transition-[transform,box-shadow] duration-[var(--duration-fast)] ease-[var(--ease-smooth-out)] hover:-translate-y-0.5 hover:shadow-[0_10px_24px_-8px_rgb(254_113_86_/_0.55)]"
		>
			Open subscription
		</a>
	</div>
{/if}
