<script lang="ts">
	import { liveQuery } from 'dexie';
	import { onMount } from 'svelte';

	import {
		beginCheckout,
		beginTrial,
		LocalBillingRequestFailed,
		openBillingPortal,
		refreshBillingProjection,
		transferBillingOwner
	} from '$lib/client/billing.js';
	import { readPlanGrants } from '$lib/client/plan-grants.js';
	import type { MaalDatabase } from '$lib/client/local/database.js';
	import * as m from '$lib/paraglide/messages.js';
	import { getLocale } from '$lib/paraglide/runtime.js';
	import BillingPlanPicker from '$lib/components/billing/billing-plan-picker.svelte';
	import { intoView } from '$lib/components/into-view.js';
	import { Button } from '$lib/components/ui/button/index.js';
	import * as Select from '$lib/components/ui/select/index.js';
	import type {
		BillingCapability,
		BillingPrice,
		BillingProjectionEnvelope
	} from '$lib/domain/billing/contracts.js';
	import type { PlanGrant } from '$lib/domain/billing/grants.js';
	import { hasCachedPermission } from '$lib/domain/household/permissions.js';

	let {
		database,
		profileId,
		householdId,
		householdName,
		workosUserId,
		localOnly,
		transferCandidates
	}: {
		database: MaalDatabase;
		profileId: string;
		householdId: string;
		householdName: string;
		workosUserId: string;
		localOnly: boolean;
		transferCandidates: readonly { workosUserId: string; name: string }[];
	} = $props();

	let capability = $state<BillingCapability | null>(null);
	/** This person's WorkOS grant of the plan, whatever the household's own subscription says. */
	let planGrant = $state<PlanGrant | undefined>();
	let prices = $state<readonly BillingPrice[]>([]);
	let trialAvailable = $state(false);
	let busy = $state(false);
	type ProblemPlace = 'plan' | 'prices' | 'transfer';
	/** What went wrong, shown by the buttons that were pressed. */
	let problem = $state<{ at: ProblemPlace; text: string } | null>(null);
	let selectedTransferUserId = $state('');

	let canManage = $state(false);

	const capabilityLabel = $derived(
		capability?.state === 'enabled'
			? capability.stripeStatus === 'trialing'
				? m.billing_trial_active()
				: capability.cancelAtPeriodEnd
					? `${m.billing_active()} · ${m.billing_cancels_at_period_end()}`
					: m.billing_active()
			: capability?.state === 'grace'
				? m.billing_grace_through({
						date: new Date(capability.graceUntil!).toLocaleDateString(getLocale(), {
							dateStyle: 'long'
						})
					})
				: planGrant
					? m.billing_active()
					: m.billing_no_active_plan()
	);
	// A personal grant leaves the other members without a plan, so their manager can still buy one.
	const householdHasPlan = $derived(
		planGrant === 'household' || capability?.state === 'enabled' || capability?.state === 'grace'
	);
	// The Worker opens the portal only for the billing owner, and only while they can manage.
	const ownsBilling = $derived(canManage && capability?.subscriberUserId === workosUserId);

	const useProjection = (projection: BillingProjectionEnvelope) => {
		capability = projection.capability;
		planGrant = projection.planGrant;
		prices = projection.prices;
		trialAvailable = projection.trialAvailable;
	};

	const refresh = async () => {
		if (busy || localOnly) return;
		busy = true;
		problem = null;
		try {
			useProjection(await refreshBillingProjection(database, profileId, householdId));
		} catch {
			problem = { at: 'plan', text: m.billing_refresh_failed() };
		} finally {
			busy = false;
		}
	};

	onMount(() => {
		const subscription = liveQuery(async () => {
			const [nextCapability, meta, membership, grants] = await Promise.all([
				database.billingCapabilities.get(householdId),
				database.remoteProjectionMeta.get(`billing:${householdId}`),
				database.memberships
					.where('[householdId+workosUserId]')
					.equals([householdId, workosUserId])
					.first(),
				readPlanGrants(database, workosUserId)
			]);
			const value = meta?.value;
			return {
				canManage: hasCachedPermission(membership, 'households:write'),
				capability: nextCapability ?? null,
				planGrant: grants[householdId],
				prices:
					typeof value === 'object' &&
					value !== null &&
					'prices' in value &&
					Array.isArray(value.prices)
						? (value.prices as BillingPrice[])
						: [],
				trialAvailable:
					typeof value === 'object' &&
					value !== null &&
					'trialAvailable' in value &&
					value.trialAvailable === true
			};
		}).subscribe((value) => {
			canManage = value.canManage;
			capability = value.capability;
			planGrant = value.planGrant;
			prices = value.prices;
			trialAvailable = value.trialAvailable;
		});
		return () => subscription.unsubscribe();
	});

	const checkout = async (priceId: string) => {
		busy = true;
		problem = null;
		try {
			const { url } = await beginCheckout(database, profileId, householdId, priceId);
			if (url) window.location.assign(url);
			else busy = false;
		} catch (cause) {
			// The Worker refuses a second checkout while Stripe still holds a subscription; the
			// billing owner fixes that in the portal, anyone else just needs to know why.
			if (
				cause instanceof LocalBillingRequestFailed &&
				cause.safeMessage.includes('already_subscribed')
			) {
				if (ownsBilling) return portal('prices');
				problem = { at: 'prices', text: m.billing_checkout_already_subscribed() };
			} else {
				problem = { at: 'prices', text: m.billing_checkout_failed() };
			}
			busy = false;
		}
	};

	const trial = async (priceId: string) => {
		busy = true;
		problem = null;
		try {
			await beginTrial(database, profileId, householdId, priceId);
			await refreshBillingProjection(database, profileId, householdId).then(useProjection);
		} catch {
			problem = { at: 'prices', text: m.billing_trial_failed() };
		} finally {
			busy = false;
		}
	};

	const portal = async (at: ProblemPlace) => {
		busy = true;
		problem = null;
		try {
			const { url } = await openBillingPortal(database, profileId, householdId);
			window.location.assign(url);
		} catch {
			problem = { at, text: m.billing_portal_failed() };
			busy = false;
		}
	};

	const transfer = async () => {
		if (!selectedTransferUserId) return;
		busy = true;
		problem = null;
		try {
			await transferBillingOwner(database, profileId, householdId, selectedTransferUserId);
			await refreshBillingProjection(database, profileId, householdId).then(useProjection);
			selectedTransferUserId = '';
		} catch {
			problem = { at: 'transfer', text: m.billing_transfer_failed() };
		} finally {
			busy = false;
		}
	};
</script>

{#snippet problemAt(place: ProblemPlace)}
	{#if problem?.at === place}
		<p class="text-sm text-destructive" role="alert" {@attach intoView}>{problem.text}</p>
	{/if}
{/snippet}

<section class="grid gap-8" aria-label={m.settings_billing()}>
	{#if localOnly}
		<p class="max-w-prose text-pretty">
			{m.billing_connect_household_before_subscribing({ householdName })}
		</p>
	{:else}
		<div class="grid gap-4">
			<div class="grid gap-1">
				<p class="wrap-anywhere text-muted-foreground">{householdName}</p>
				<p class="font-display text-2xl leading-tight font-bold tracking-tight">
					{capabilityLabel}
				</p>
				{#if capability?.state === 'grace'}
					<p class="mt-1 max-w-prose text-pretty">{m.billing_grace_notice()}</p>
				{:else if !householdHasPlan}
					<p class="mt-1 max-w-prose text-pretty">{m.billing_what_you_get()}</p>
				{/if}
			</div>
			<div class="flex flex-wrap gap-2">
				{#if canManage && !householdHasPlan && prices.length === 0}
					<Button disabled={busy} onclick={() => void refresh()}>
						{busy ? m.settings_loading_billing() : m.billing_see_plans()}
					</Button>
				{:else if !ownsBilling}
					<Button variant="secondary" disabled={busy} onclick={() => void refresh()}>
						{busy ? m.settings_loading_billing() : m.settings_refresh()}
					</Button>
				{/if}
				{#if ownsBilling}
					<Button variant="secondary" disabled={busy} onclick={() => void portal('plan')}>
						{busy ? m.billing_opening() : m.billing_manage_subscriptions()}
					</Button>
				{/if}
			</div>
			{@render problemAt('plan')}
		</div>

		{#if canManage && !householdHasPlan && prices.length > 0}
			<div class="grid gap-4">
				<BillingPlanPicker
					pricing={prices}
					{trialAvailable}
					disabled={busy}
					onselect={(priceId) => void checkout(priceId)}
					ontrial={(priceId) => void trial(priceId)}
				/>
				{@render problemAt('prices')}
			</div>
		{/if}

		{#if ownsBilling && transferCandidates.length > 0}
			<div class="flex flex-wrap items-end gap-2">
				<label class="grid min-w-0 flex-[1_1_12rem] gap-1.5 text-sm font-semibold">
					{m.billing_transfer_ownership()}
					<Select.Root type="single" bind:value={selectedTransferUserId}>
						<Select.Trigger>
							{transferCandidates.find(({ workosUserId: id }) => id === selectedTransferUserId)
								?.name ?? m.billing_choose_household_manager()}
						</Select.Trigger>
						<Select.Content aria-label={m.billing_transfer_ownership()}>
							{#each transferCandidates as candidate (candidate.workosUserId)}
								<Select.Item value={candidate.workosUserId}>{candidate.name}</Select.Item>
							{/each}
						</Select.Content>
					</Select.Root>
				</label>
				<Button
					type="button"
					variant="secondary"
					disabled={busy || !selectedTransferUserId}
					onclick={() => void transfer()}>{m.billing_transfer()}</Button
				>
				<div class="basis-full empty:hidden">{@render problemAt('transfer')}</div>
			</div>
		{/if}
	{/if}
</section>
