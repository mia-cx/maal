<script lang="ts">
	import { Badge } from '$lib/components/ui/badge/index.js';
	import { Button } from '$lib/components/ui/button/index.js';
	import type { BillingPrice } from '$lib/domain/billing/contracts.js';
	import * as m from '$lib/paraglide/messages.js';
	import { getLocale } from '$lib/paraglide/runtime.js';

	/** One plan, paid per week, month or year. Beside each other with enough room, otherwise as rows. */
	let {
		pricing,
		trialAvailable,
		disabled = false,
		onselect,
		ontrial
	}: {
		pricing: readonly BillingPrice[];
		trialAvailable: boolean;
		disabled?: boolean;
		onselect: (priceId: string) => void;
		ontrial: (priceId: string) => void;
	} = $props();

	const id = $props.id();
	const money = (amount: number, currency: string): string =>
		new Intl.NumberFormat(getLocale(), {
			style: 'currency',
			currency,
			maximumFractionDigits: amount % 100 === 0 ? 0 : 2
		}).format(amount / 100);
	const period = ({ interval, intervalCount }: BillingPrice): string => {
		if (intervalCount !== 1)
			return m.landing_per_period({ period: `${intervalCount} ${interval}s` });
		if (interval === 'week') return m.landing_per_week();
		return interval === 'month' ? m.landing_per_month() : m.landing_per_year();
	};

	const startsTrial = (price: BillingPrice): boolean =>
		trialAvailable && price.trialConfigured === true;
	/** The one salmon button: the trial if there is one, otherwise the best value. */
	const mainPriceId = $derived(
		(pricing.find(startsTrial) ?? pricing.find(({ interval }) => interval === 'year'))?.id
	);
</script>

{#if pricing.length}
	<div class="@container">
		<ul class="grid gap-6 @min-[38rem]:grid-cols-3 @min-[38rem]:gap-4">
			{#each pricing as price (price.id)}
				<li
					class="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 @min-[38rem]:flex-col @min-[38rem]:justify-start @min-[38rem]:gap-5"
				>
					<p
						id={`${id}-${price.id}`}
						class="flex min-w-0 flex-[1_1_8.5rem] flex-wrap items-baseline gap-x-2 gap-y-1.5 @min-[38rem]:flex-none @min-[38rem]:flex-col @min-[38rem]:items-center @min-[38rem]:gap-1"
					>
						<span
							class="font-display text-3xl leading-none font-bold tracking-tight tabular-nums @min-[38rem]:text-5xl"
							>{money(price.amountMinor, price.currency)}</span
						>
						<span class="text-base text-muted-foreground">{period(price)}</span>
						{#if price.interval === 'year'}
							<Badge variant="secondary" class="self-center">{m.billing_best_value()}</Badge>
						{/if}
					</p>
					<Button
						class="@min-[38rem]:mt-auto"
						variant={price.id === mainPriceId ? 'default' : 'secondary'}
						aria-describedby={`${id}-${price.id}`}
						{disabled}
						onclick={() => (startsTrial(price) ? ontrial(price.id) : onselect(price.id))}
					>
						{startsTrial(price) ? m.billing_start_trial() : m.landing_subscribe()}
					</Button>
				</li>
			{/each}
		</ul>
	</div>
{:else}
	<p class="text-base text-muted-foreground">{m.billing_pricing_unavailable()}</p>
{/if}
