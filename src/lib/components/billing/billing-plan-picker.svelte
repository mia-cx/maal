<script lang="ts">
	import { Badge } from '$lib/components/ui/badge/index.js';
	import { Button } from '$lib/components/ui/button/index.js';
	import type { BillingPrice, BillingPriceInterval } from '$lib/domain/billing/contracts.js';
	import * as m from '$lib/paraglide/messages.js';
	import { getLocale } from '$lib/paraglide/runtime.js';

	/**
	 * One plan, paid per week, month or year. Beside each other with enough room, otherwise as rows.
	 * Without prices it is just as tall, so nothing moves when they arrive.
	 */
	let {
		pricing,
		trialAvailable,
		disabled = false,
		onselect,
		ontrial
	}: {
		/** Empty while they are on their way. */
		pricing: readonly BillingPrice[];
		trialAvailable: boolean;
		disabled?: boolean;
		onselect: (priceId: string) => void;
		ontrial: (priceId: string) => void;
	} = $props();

	type Row = Pick<BillingPrice, 'interval' | 'intervalCount'> & { price?: BillingPrice };

	const id = $props.id();
	const intervals: readonly BillingPriceInterval[] = ['week', 'month', 'year'];
	const rows = $derived<readonly Row[]>(
		pricing.length
			? pricing.map((price) => ({ ...price, price }))
			: intervals.map((interval) => ({ interval, intervalCount: 1 }))
	);
	const money = ({ amountMinor, currency }: BillingPrice): string =>
		new Intl.NumberFormat(getLocale(), {
			style: 'currency',
			currency,
			maximumFractionDigits: amountMinor % 100 === 0 ? 0 : 2
		}).format(amountMinor / 100);
	const period = ({ interval, intervalCount }: Row): string => {
		if (intervalCount !== 1)
			return m.landing_per_period({ period: `${intervalCount} ${interval}s` });
		if (interval === 'week') return m.landing_per_week();
		return interval === 'month' ? m.landing_per_month() : m.landing_per_year();
	};

	/** The one salmon button: a trial starts by the month, and the year is the best value. */
	const mainInterval = $derived<BillingPriceInterval>(trialAvailable ? 'month' : 'year');
</script>

<div class="@container">
	<ul class="grid gap-6 @min-[36rem]:grid-cols-3 @min-[36rem]:gap-4">
		{#each rows as row (row.interval + row.intervalCount)}
			{@const { price } = row}
			<li
				class="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 @min-[36rem]:flex-col @min-[36rem]:justify-start @min-[36rem]:gap-5"
			>
				<div
					id={`${id}-${row.interval}`}
					class="grid min-w-0 flex-[1_1_7rem] gap-1.5 @min-[36rem]:flex-none @min-[36rem]:justify-items-center"
				>
					<!-- On a line of its own, so its width changes nothing around it. -->
					<p
						class="font-display text-3xl leading-none font-bold tracking-tight whitespace-nowrap tabular-nums @min-[36rem]:text-5xl"
					>
						{#if price}
							{money(price)}
						{:else}
							<span class="inline-block w-[2ch] rounded-full bg-field">&nbsp;</span>
						{/if}
					</p>
					<p class="flex flex-wrap items-center gap-x-2 gap-y-1.5 @min-[36rem]:flex-col">
						<span class="text-base text-muted-foreground">{period(row)}</span>
						{#if row.interval === 'year'}
							<Badge variant="secondary">{m.billing_best_value()}</Badge>
						{/if}
					</p>
				</div>
				<Button
					class="@min-[36rem]:mt-auto"
					variant={price && row.interval === mainInterval ? 'default' : 'secondary'}
					aria-describedby={`${id}-${row.interval}`}
					disabled={disabled || !price}
					onclick={() => price && (trialAvailable ? ontrial : onselect)(price.id)}
				>
					<!-- As wide as the longest of the two, whichever it turns out to be. -->
					<span class="grid *:[grid-area:1/1]">
						<span class={{ invisible: !price || !trialAvailable }}>{m.billing_start_trial()}</span>
						<span class={{ invisible: !price || trialAvailable }}>{m.landing_subscribe()}</span>
					</span>
				</Button>
			</li>
		{/each}
	</ul>
</div>
