<script lang="ts">
	import { longDate, moneyText } from '$lib/components/billing/price-text.js';
	import { Button } from '$lib/components/ui/button/index.js';
	import * as Dialog from '$lib/components/ui/dialog/index.js';
	import type { BillingPortalPage } from '$lib/domain/billing/contracts.js';
	import * as m from '$lib/paraglide/messages.js';

	/** Someone's own invoices, when Stripe's page can't show them without those of who paid before. */
	let {
		open = $bindable(false),
		invoices,
		ondetails
	}: {
		open?: boolean;
		invoices: NonNullable<BillingPortalPage['invoices']>;
		/** Goes on to Stripe's page, for the payment method. */
		ondetails: () => void;
	} = $props();
</script>

<Dialog.Root bind:open>
	<Dialog.Content class="sm:max-w-[26rem]">
		<Dialog.Header><Dialog.Title>{m.billing_payment_and_invoices()}</Dialog.Title></Dialog.Header>
		<ul class="grid max-h-[50dvh] overflow-y-auto">
			{#each invoices as invoice (invoice.url)}
				<li>
					<a
						class="flex min-h-11 items-center justify-between gap-4 text-base underline underline-offset-4"
						href={invoice.url}
						target="_blank"
						rel="external noreferrer"
					>
						<span>{longDate(invoice.createdAt)}</span>
						<span class="tabular-nums">{moneyText(invoice)}</span>
					</a>
				</li>
			{/each}
		</ul>
		<Dialog.Footer>
			<Button variant="secondary" onclick={ondetails}>{m.billing_payment_details()}</Button>
		</Dialog.Footer>
	</Dialog.Content>
</Dialog.Root>
