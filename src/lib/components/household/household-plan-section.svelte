<script lang="ts">
	import { tick, untrack } from 'svelte';

	import { resolve } from '$app/paths';
	import {
		beginCheckout,
		beginTrial,
		LocalBillingRequestFailed,
		openBillingPortal,
		refreshBillingProjection,
		transferBillingOwner
	} from '$lib/client/billing.js';
	import type { HouseholdPlan } from '$lib/client/household-plan.js';
	import type { MaalDatabase } from '$lib/client/local/database.js';
	import BillingPlanPicker from '$lib/components/billing/billing-plan-picker.svelte';
	import { whoCanStart } from '$lib/components/billing/plan-context.js';
	import { intoView } from '$lib/components/into-view.js';
	import { keepsHeight } from '$lib/components/keeps-height.js';
	import SettingsGroup from '$lib/components/settings-group.svelte';
	import { Button } from '$lib/components/ui/button/index.js';
	import * as Select from '$lib/components/ui/select/index.js';
	import { billingCapabilityIsEnabledAt, MAAL_TRIAL_DAYS } from '$lib/domain/billing/capability.js';
	import * as m from '$lib/paraglide/messages.js';
	import { getLocale } from '$lib/paraglide/runtime.js';

	/**
	 * The household's plan: what it has, and for a manager the way to start, manage or hand it over.
	 * It asks the server each time it opens, and shows what this device knows until the answer is here.
	 * Its height never shrinks and leaves room for prices and errors, so the page below stays put.
	 */
	let {
		database,
		profileId,
		householdId,
		householdName,
		workosUserId,
		plan,
		signInHref,
		transferCandidates
	}: {
		database: MaalDatabase;
		profileId: string;
		householdId: string;
		householdName: string;
		workosUserId: string;
		plan: HouseholdPlan;
		/** Where to sign in first, for someone whose session ended. It comes back to the next step. */
		signInHref: string | null;
		transferCandidates: readonly { workosUserId: string; name: string }[];
	} = $props();

	let online = $state(navigator.onLine);
	let opening = false;
	let lastRead = 0;
	let answer = $state<'none' | 'arrived' | 'failed'>('none');
	let busy = $state(false);
	let problem = $state<string | null>(null);
	let selectedTransferUserId = $state('');
	let status = $state<HTMLElement | null>(null);

	const capability = $derived(plan.capability);
	const longDate = (date: string): string =>
		new Date(date).toLocaleDateString(getLocale(), { dateStyle: 'long' });
	const statusLabel = $derived.by(() => {
		if (capability?.state === 'enabled') {
			const label =
				capability.stripeStatus === 'trialing' && capability.currentPeriodEnd
					? m.billing_trial_until({ date: longDate(capability.currentPeriodEnd) })
					: m.billing_active();
			return capability.cancelAtPeriodEnd
				? `${label} · ${m.billing_cancels_at_period_end()}`
				: label;
		}
		if (capability?.state === 'grace' && capability.graceUntil) {
			return m.billing_grace_through({ date: longDate(capability.graceUntil) });
		}
		return plan.planGrant ? m.billing_active() : m.billing_no_active_plan();
	});
	// The Worker opens the portal only for the billing owner, and only while they can manage.
	const ownsBilling = $derived(plan.canManage && capability?.subscriberUserId === workosUserId);
	/** The stored plan ran out, so the prices probably come next. Their place is kept meanwhile. */
	const mayHaveEnded = $derived(
		plan.canManage &&
			plan.hasPlan &&
			plan.planGrant !== 'household' &&
			answer === 'none' &&
			online &&
			!signInHref &&
			!(capability && billingCapabilityIsEnabledAt(capability, Date.now()))
	);
	const pricing = $derived(plan.canStart ? plan.prices : []);
	/** Nobody stores whether there is a payment method yet, so the words are true either way. */
	const trialMayGoOn = $derived(
		ownsBilling &&
			capability?.state === 'enabled' &&
			capability.stripeStatus === 'trialing' &&
			!capability.cancelAtPeriodEnd
	);
	const trialTerms = m.billing_trial_terms({ days: MAAL_TRIAL_DAYS });
	/** Everything `problem` can say. The section keeps room for the longest. */
	const possibleProblems = [
		m.billing_trial_failed,
		m.billing_checkout_failed,
		m.billing_checkout_already_subscribed,
		m.billing_portal_failed,
		m.billing_transfer_failed,
		m.billing_start_when_online
	];

	/** Always asks again, because what a button just did is not in an answer that is still on its way. */
	const load = async () => {
		const read = (lastRead += 1);
		const projection = await refreshBillingProjection(database, profileId, householdId).catch(
			() => null
		);
		if (read === lastRead) answer = projection?.prices.length ? 'arrived' : 'failed';
		return projection;
	};
	// A value of its own, because the answer brings a new `plan`, which must not ask again.
	const canAsk = $derived(online && !signInHref && !plan.localOnly);
	$effect(() => {
		if (!canAsk || opening) return;
		opening = true;
		untrack(() => void load().finally(() => (opening = false)));
	});

	/**
	 * Runs what a button does. The buttons stay off when it leaves for Stripe. Otherwise the focus stays
	 * on the button, or goes to the status when the button is gone.
	 */
	const run = async (action: () => Promise<'leaves' | void>) => {
		const pressed = document.activeElement;
		busy = true;
		problem = null;
		if ((await action()) === 'leaves') return;
		busy = false;
		await tick();
		if (document.activeElement === document.body) {
			(pressed instanceof HTMLElement && pressed.isConnected ? pressed : status)?.focus();
		}
	};

	const openPortal = async (): Promise<'leaves' | void> => {
		try {
			const { url } = await openBillingPortal(database, profileId, householdId);
			window.location.assign(url);
			return 'leaves';
		} catch {
			problem = m.billing_portal_failed();
		}
	};

	const checkout = (priceId: string) =>
		run(async () => {
			try {
				const { url } = await beginCheckout(database, profileId, householdId, priceId);
				if (!url) return;
				window.location.assign(url);
				return 'leaves';
			} catch (cause) {
				// The Worker refuses a second checkout while Stripe still holds a subscription; the
				// billing owner fixes that in the portal, anyone else just needs to know why.
				const subscribed =
					cause instanceof LocalBillingRequestFailed &&
					cause.safeMessage.includes('already_subscribed');
				if (subscribed && ownsBilling) return openPortal();
				problem = subscribed
					? m.billing_checkout_already_subscribed()
					: m.billing_checkout_failed();
			}
		});

	const trial = (priceId: string) =>
		run(async () => {
			const started = await beginTrial(database, profileId, householdId, priceId).then(
				() => true,
				() => false
			);
			// Also after a failure: the trial may run already, or someone else's just started.
			const projection = await load();
			if (!started && projection?.capability.state !== 'enabled')
				problem = m.billing_trial_failed();
		});

	const transfer = () =>
		run(async () => {
			try {
				await transferBillingOwner(database, profileId, householdId, selectedTransferUserId);
				selectedTransferUserId = '';
			} catch {
				problem = m.billing_transfer_failed();
				return;
			}
			await load();
		});
</script>

<svelte:window ononline={() => (online = true)} onoffline={() => (online = false)} />

{#snippet picker()}
	<BillingPlanPicker
		{pricing}
		trialAvailable={plan.trialAvailable}
		disabled={busy || !online}
		onselect={(priceId) => void checkout(priceId)}
		ontrial={(priceId) => void trial(priceId)}
	/>
{/snippet}

<!-- Words that take the place of the prices, which keep their room. -->
{#snippet insteadOfPrices(text: string, action?: 'signIn' | 'tryAgain')}
	<div class="grid *:[grid-area:1/1]">
		<div class="invisible" inert aria-hidden="true">{@render picker()}</div>
		<div class="grid place-content-center justify-items-center gap-3 text-center">
			<p class="max-w-prose text-base text-pretty" role="status">{text}</p>
			{#if action === 'signIn'}
				<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- the address is on the Worker -->
				<Button href={signInHref}>{m.app_sign_in()}</Button>
			{:else if action === 'tryAgain'}
				<Button
					variant="secondary"
					onclick={() => {
						answer = 'none';
						void load();
					}}>{m.menu_try_again()}</Button
				>
			{/if}
		</div>
	</div>
{/snippet}

<SettingsGroup id="plan" title={m.billing_plan()}>
	<div class="grid content-start gap-5" {@attach keepsHeight}>
		{#if plan.localOnly}
			<p class="max-w-prose text-base text-pretty wrap-anywhere">
				{m.billing_only_on_device({ householdName })}
			</p>
			<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- the route path is resolved before its query string is appended -->
			<Button
				variant="secondary"
				class="justify-self-start"
				href={signInHref ?? `${resolve('/onboarding')}?new=1`}
			>
				{m.app_new_household()}
			</Button>
		{:else}
			<div class="grid gap-1">
				<p
					bind:this={status}
					role="status"
					tabindex="-1"
					class="font-display text-2xl leading-tight font-bold tracking-tight"
				>
					{statusLabel}
				</p>
				{#if capability?.state === 'grace'}
					<p class="mt-1 max-w-prose text-pretty">{m.billing_grace_notice()}</p>
				{:else if plan.canStart || mayHaveEnded}
					<p class="mt-1 max-w-prose text-pretty">{m.billing_what_you_get()}</p>
				{:else if !plan.hasPlan && !plan.canManage}
					<p class="mt-1 max-w-prose text-pretty wrap-anywhere">{whoCanStart(plan)}</p>
				{:else if trialMayGoOn}
					<p class="mt-1 max-w-prose text-pretty">
						{m.billing_after_trial({ button: m.billing_manage_subscriptions() })}
					</p>
				{/if}
			</div>

			{#if plan.canStart || mayHaveEnded}
				{#if online && signInHref}
					{@render insteadOfPrices(m.billing_sign_in_to_choose(), 'signIn')}
				{:else if pricing.length > 0}
					{@render picker()}
				{:else if !online}
					{@render insteadOfPrices(m.billing_start_when_online())}
				{:else if answer === 'failed'}
					{@render insteadOfPrices(m.billing_plans_load_failed(), 'tryAgain')}
				{:else}
					<div inert aria-hidden="true">{@render picker()}</div>
					<p class="sr-only" role="status">{m.settings_loading_billing()}</p>
				{/if}
			{/if}

			{#if ownsBilling}
				<Button
					variant="secondary"
					class="justify-self-start"
					disabled={busy}
					onclick={() => void run(openPortal)}>{m.billing_manage_subscriptions()}</Button
				>
				{#if transferCandidates.length > 0}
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
							variant="secondary"
							disabled={busy || !selectedTransferUserId}
							onclick={() => void transfer()}>{m.billing_transfer()}</Button
						>
					</div>
				{/if}
			{/if}

			{#if plan.canManage}
				<!-- Room for the terms of the trial, or for what went wrong. -->
				<div class="grid text-sm *:[grid-area:1/1]">
					{#each possibleProblems as text (text)}
						<p class="invisible" aria-hidden="true">{text()}</p>
					{/each}
					{#if plan.canStart}
						<p class="invisible text-base" aria-hidden="true">{trialTerms}</p>
					{/if}
					{#if problem}
						<p class="text-destructive" role="alert" {@attach intoView}>{problem}</p>
					{:else if !online && pricing.length > 0}
						<p class="text-muted-foreground" role="status">{m.billing_start_when_online()}</p>
					{:else if pricing.length > 0 && plan.trialAvailable && !signInHref}
						<p class="text-base">{trialTerms}</p>
					{/if}
				</div>
			{/if}
		{/if}
	</div>
</SettingsGroup>
