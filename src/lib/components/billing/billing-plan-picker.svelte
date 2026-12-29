<script lang="ts">
	import { moneyText, periodText } from '$lib/components/billing/price-text.js';
	import { Badge } from '$lib/components/ui/badge/index.js';
	import { Button, type ButtonVariant } from '$lib/components/ui/button/index.js';
	import type { BillingPrice, BillingPriceInterval } from '$lib/domain/billing/contracts.js';
	import * as m from '$lib/paraglide/messages.js';

	/**
	 * One plan, paid per week, month or year, to start or to switch to. Beside each other with enough
	 * room, otherwise as rows. It is just as tall without prices and with every label, so nothing moves.
	 */
	let {
		pricing,
		trialAvailable,
		running = null,
		disabled = false,
		onchoose
	}: {
		/** Empty while they are on their way. */
		pricing: readonly BillingPrice[];
		trialAvailable: boolean;
		/** The plan that runs now, and the one that was chosen to come after it. */
		running?: {
			readonly priceId: string | null;
			readonly nextPriceId?: string | undefined;
			/** It was cancelled, so there is nothing to switch. */
			readonly ends: boolean;
		} | null;
		disabled?: boolean;
		onchoose: (priceId: string) => void;
	} = $props();

	type Row = Pick<BillingPrice, 'interval' | 'intervalCount'> & { price?: BillingPrice };
	interface Choice {
		readonly label: () => string;
		readonly variant?: ButtonVariant;
		readonly off?: boolean;
	}

	const id = $props.id();
	const intervals: readonly BillingPriceInterval[] = ['week', 'month', 'year'];
	const rows = $derived<readonly Row[]>(
		pricing.length
			? pricing.map((price) => ({ ...price, price }))
			: intervals.map((interval) => ({ interval, intervalCount: 1 }))
	);

	/** The one salmon button: a trial starts by the month, and the year is the best value. */
	const mainInterval = $derived<BillingPriceInterval>(trialAvailable ? 'month' : 'year');
	const labels = [
		m.billing_start_trial,
		m.landing_subscribe,
		m.billing_switch,
		m.billing_plan_now,
		m.billing_plan_next,
		m.billing_keep_plan
	];
	const choiceFor = (price: BillingPrice): Choice => {
		if (!running) {
			return {
				label: trialAvailable ? m.billing_start_trial : m.landing_subscribe,
				variant: price.interval === mainInterval ? 'default' : 'secondary'
			};
		}
		if (price.id === running.nextPriceId) return { label: m.billing_plan_next, off: true };
		if (price.id !== running.priceId) return { label: m.billing_switch, off: running.ends };
		return running.nextPriceId
			? { label: m.billing_keep_plan }
			: { label: m.billing_plan_now, off: true };
	};
</script>

<div class="@container">
	<ul class="grid gap-6 @min-[36rem]:grid-cols-3 @min-[36rem]:gap-4">
		{#each rows as row (row.interval + row.intervalCount)}
			{@const { price } = row}
			{@const choice = price && choiceFor(price)}
			{@const isNow = Boolean(price && running?.priceId === price.id)}
			<li
				aria-current={isNow || undefined}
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
							{moneyText(price)}
						{:else}
							<span class="inline-block w-[2ch] rounded-full bg-field">&nbsp;</span>
						{/if}
					</p>
					<p class="flex flex-wrap items-center gap-x-2 gap-y-1.5 @min-[36rem]:flex-col">
						<span class="text-base text-muted-foreground">{periodText(row)}</span>
						{#if row.interval === 'year'}
							<Badge variant="secondary">{m.billing_best_value()}</Badge>
						{/if}
					</p>
				</div>
				<Button
					class={[
						'@min-[36rem]:mt-auto',
						isNow && choice?.off && 'disabled:bg-foreground disabled:text-background'
					]}
					variant={choice?.variant ?? 'secondary'}
					aria-describedby={`${id}-${row.interval}`}
					disabled={disabled || !choice || choice.off}
					onclick={() => price && onchoose(price.id)}
				>
					<!-- As wide as the longest of them, whichever it turns out to be. -->
					<span class="grid *:[grid-area:1/1]">
						{#each labels as label (label)}
							<span class={{ invisible: choice?.label !== label }}>{label()}</span>
						{/each}
					</span>
				</Button>
			</li>
		{/each}
	</ul>
</div>
