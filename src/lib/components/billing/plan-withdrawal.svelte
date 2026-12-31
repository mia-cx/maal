<script lang="ts">
	import { LocalBillingRequestFailed, withdrawFromPlan } from '$lib/client/billing.js';
	import type { MaalDatabase } from '$lib/client/local/database.js';
	import { downloadBlob } from '$lib/client/portability/download.js';
	import { longDate, moneyText } from '$lib/components/billing/price-text.js';
	import DeleteConfirmDialog from '$lib/components/delete-confirm-dialog.svelte';
	import { intoView } from '$lib/components/into-view.js';
	import SettingsFacts from '$lib/components/settings-facts.svelte';
	import { Button } from '$lib/components/ui/button/index.js';
	import type { BillingCapability, WithdrawalReceipt } from '$lib/domain/billing/contracts.js';
	import { canWithdraw } from '$lib/domain/billing/withdrawal.js';
	import * as m from '$lib/paraglide/messages.js';
	import { getLocale } from '$lib/paraglide/runtime.js';

	/**
	 * The legal way to change your mind (BW 6:230oa): a button for as long as the period runs, a dialog
	 * that names the person and the contract, and a confirmation with the date and time to keep.
	 */
	let {
		database,
		profileId,
		householdId,
		householdName,
		person,
		capability,
		disabled = false,
		onwithdrawn
	}: {
		database: MaalDatabase;
		profileId: string;
		householdId: string;
		householdName: string;
		/** Who withdraws. */
		person: { readonly name: string; readonly email: string | null };
		capability: Pick<BillingCapability, 'withdrawalUntil' | 'stripeStatus'>;
		disabled?: boolean;
		/** The plan is over. */
		onwithdrawn?: () => Promise<unknown>;
	} = $props();

	const dayMs = 24 * 60 * 60 * 1_000;

	let open = $state(false);
	let error = $state<string | null>(null);
	let receipt = $state.raw<WithdrawalReceipt | null>(null);

	/** The last whole day, because the period can end in the middle of the next. */
	const until = $derived(
		capability.withdrawalUntil &&
			longDate(new Date(Date.parse(capability.withdrawalUntil) - dayMs).toISOString())
	);
	const facts = $derived([
		{
			label: m.settings_name(),
			value: person.email ? `${person.name} (${person.email})` : person.name
		},
		{ label: m.app_household(), value: householdName }
	]);
	const outcome = $derived(
		receipt && [
			m.billing_withdrawn({
				date: new Date(receipt.submittedAt).toLocaleString(getLocale(), {
					dateStyle: 'long',
					timeStyle: 'long'
				})
			}),
			...(receipt.refund ? [m.billing_refund_coming({ amount: moneyText(receipt.refund) })] : [])
		]
	);

	const withdraw = async () => {
		error = null;
		try {
			receipt = await withdrawFromPlan(database, profileId, householdId);
		} catch (cause) {
			error =
				cause instanceof LocalBillingRequestFailed &&
				cause.safeMessage.includes('withdrawal_period_over')
					? m.billing_withdraw_too_late()
					: m.billing_withdraw_failed();
			return;
		}
		open = false;
		await onwithdrawn?.();
	};

	const save = () => {
		if (!receipt || !outcome) return;
		const lines = ['Maal', ...outcome, ...facts.map(({ label, value }) => `${label}: ${value}`)];
		downloadBlob(
			new Blob([lines.join('\n') + '\n'], { type: 'text/plain;charset=utf-8' }),
			`maal-${receipt.submittedAt.slice(0, 10)}.txt`
		);
	};
</script>

{#if outcome}
	<div class="grid justify-items-start gap-3" {@attach intoView}>
		<p role="status" class="max-w-prose text-base text-pretty">{outcome.join(' ')}</p>
		<Button variant="secondary" onclick={save}>{m.billing_save_confirmation()}</Button>
	</div>
{:else if canWithdraw(capability, Date.now())}
	<div class="flex flex-wrap items-center gap-x-4 gap-y-2">
		<Button
			variant="secondary"
			{disabled}
			onclick={() => {
				error = null;
				open = true;
			}}>{m.billing_withdraw()}</Button
		>
		{#if until}
			<p class="text-sm text-muted-foreground">{m.billing_withdraw_until({ date: until })}</p>
		{/if}
	</div>
{/if}

<DeleteConfirmDialog
	bind:open
	title={m.billing_withdraw()}
	description={m.billing_withdraw_explained()}
	confirmLabel={m.billing_withdraw_confirm()}
	{error}
	onconfirm={withdraw}
>
	{#snippet details()}<SettingsFacts {facts} />{/snippet}
</DeleteConfirmDialog>
