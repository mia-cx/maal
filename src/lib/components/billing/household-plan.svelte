<script lang="ts">
	import { tick, untrack } from 'svelte';

	import {
		beginCheckout,
		beginTrial,
		CHECKOUT_WEBHOOK_WAIT_MS,
		LocalBillingRequestFailed,
		openBillingPortal,
		refreshBillingProjection,
		setPlanCancellation,
		switchPlan,
		transferBillingOwner
	} from '$lib/client/billing.js';
	import { refreshRemoteHousehold } from '$lib/client/household-administration.js';
	import type { HouseholdPlan } from '$lib/client/household-plan.js';
	import type { MaalDatabase } from '$lib/client/local/database.js';
	import BillingPlanPicker from '$lib/components/billing/billing-plan-picker.svelte';
	import OnlyOnDevice from '$lib/components/billing/only-on-device.svelte';
	import OwnInvoicesDialog from '$lib/components/billing/own-invoices-dialog.svelte';
	import { planStatus, whoCanStart } from '$lib/components/billing/plan-context.js';
	import PlanTerms from '$lib/components/billing/plan-terms.svelte';
	import PlanWithdrawal from '$lib/components/billing/plan-withdrawal.svelte';
	import { longDate, moneyText, periodText } from '$lib/components/billing/price-text.js';
	import DeleteConfirmDialog from '$lib/components/delete-confirm-dialog.svelte';
	import { intoView } from '$lib/components/into-view.js';
	import { keepsHeight } from '$lib/components/keeps-height.js';
	import { Button } from '$lib/components/ui/button/index.js';
	import * as Select from '$lib/components/ui/select/index.js';
	import {
		billingCapabilityIsEnabledAt,
		MAAL_TRIAL_DAYS,
		subscriptionIsOpen
	} from '$lib/domain/billing/capability.js';
	import type { BillingPortalPage, BillingPrice, Refund } from '$lib/domain/billing/contracts.js';
	import type { PlanPlace } from '$lib/domain/billing/plan-places.js';
	import * as m from '$lib/paraglide/messages.js';

	/**
	 * The household's plan: the prices without one, and with one its status. Who pays for it can switch,
	 * cancel, withdraw or hand it over here. It asks the server each time it opens, and shows what this
	 * device knows until the answer is here. Its height never shrinks and leaves room for prices and
	 * errors, so nothing moves.
	 */
	let {
		database,
		profileId,
		householdId,
		householdName,
		workosUserId,
		person,
		plan,
		signInHref,
		transferCandidates,
		from,
		paid,
		onstarted
	}: {
		database: MaalDatabase;
		profileId: string;
		householdId: string;
		householdName: string;
		workosUserId: string;
		/** Whose profile this is, for a statement that they withdraw. */
		person: { readonly name: string; readonly email: string | null };
		plan: HouseholdPlan;
		/** Where to sign in first, for someone whose session ended. It comes back to the next step. */
		signInHref: string | null;
		transferCandidates: readonly { workosUserId: string; name: string }[];
		/** The place that needed a plan. Stripe brings it back here with someone who paid. */
		from: PlanPlace;
		/** Someone just paid at Stripe. The plan follows once Stripe told the Worker. */
		paid: boolean;
		/** The plan that this person started here runs now. */
		onstarted: () => void;
	} = $props();

	let online = $state(navigator.onLine);
	let opening = false;
	let lastRead = 0;
	let answer = $state<'none' | 'arrived' | 'failed'>('none');
	let busy = $state(false);
	let problem = $state<string | null>(null);
	let selectedTransferUserId = $state('');
	let heading = $state<HTMLElement | null>(null);
	let awaitsPayment = $state(untrack(() => paid));

	const capability = $derived(plan.capability);
	const pays = $derived(capability?.subscriberUserId === workosUserId);
	// The Worker opens the portal only for the billing owner, and only while they can manage.
	const ownsBilling = $derived(plan.canManage && pays);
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
	const offersPlan = $derived(plan.canStart || mayHaveEnded);
	/** Their plan runs, so they can choose another one. */
	const switches = $derived(!offersPlan && ownsBilling && capability?.state === 'enabled');
	const pricing = $derived(plan.canStart || switches ? plan.prices : []);
	const nextPrice = $derived(plan.prices.find(({ id }) => id === capability?.scheduledPriceId));
	const priceNow = $derived(plan.prices.find(({ id }) => id === capability?.stripePriceId));
	const canCancel = $derived(
		ownsBilling && !!capability?.stripeStatus && subscriptionIsOpen(capability.stripeStatus)
	);
	/** They cancelled a plan that still runs, so they can take that back. */
	const canKeep = $derived(switches && !!capability?.cancelAtPeriodEnd);
	/** Nobody stores whether there is a payment method yet, so the words are true either way. */
	const afterTrial = (date: string, price: Omit<BillingPrice, 'id' | 'lookupKey'>) =>
		m.billing_after_trial({
			button: m.billing_payment_and_invoices(),
			price: moneyText(price),
			period: periodText(price),
			date
		});
	/** As long as any price and date, to keep room for them. */
	const longestAfterTrial = afterTrial(longDate('2028-09-30T12:00:00.000Z'), {
		amountMinor: 9_999,
		currency: 'eur',
		interval: 'month',
		intervalCount: 1
	});
	/** What comes after now, for the one who pays. */
	const outlook = $derived.by(() => {
		if (capability?.state === 'grace') return m.billing_grace_notice();
		if (!switches || !capability?.currentPeriodEnd || capability.cancelAtPeriodEnd) return null;
		const date = longDate(capability.currentPeriodEnd);
		if (capability.stripeStatus === 'trialing') return priceNow ? afterTrial(date, priceNow) : null;
		return nextPrice
			? m.billing_next_plan({ date, price: moneyText(nextPrice), period: periodText(nextPrice) })
			: m.billing_switch_starts({ date });
	});
	const trialTerms = m.billing_trial_terms({ days: MAAL_TRIAL_DAYS });
	const supportEmail = 'support@maal.is';
	/** The words around the address, which is a link. */
	const refusal = m.billing_new_plan_refused({ email: supportEmail }).split(supportEmail);
	let endsNowOpen = $state(false);
	let invoicesOpen = $state(false);
	let ownInvoices = $state.raw<NonNullable<BillingPortalPage['invoices']>>([]);
	/** Keeps the confirmation on screen, whoever the plan belongs to by then. */
	let withdrew = $state(false);
	/** They see the prices, and that support has to let them start. A running plan is never refused. */
	const refused = $derived(
		plan.canStart && plan.newPlanRefused && !signInHref && !(online && awaitsPayment)
	);
	/** Everything `problem` can say. The page keeps room for the longest. */
	const possibleProblems = [
		m.billing_trial_failed,
		m.billing_checkout_failed,
		m.billing_checkout_already_subscribed,
		m.billing_portal_failed,
		m.billing_transfer_failed,
		m.billing_change_failed,
		m.billing_plans_load_failed,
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

	// Signing in on a new device brings nobody else in the household, and one of them may take over the
	// billing. Without an answer, the ones this device knows stay. Untracked, because the answer changes
	// what the page reads, which must not ask again.
	const needsMembers = $derived(canAsk && ownsBilling);
	$effect(() => {
		if (!needsMembers) return;
		untrack(
			() => void refreshRemoteHousehold(database, profileId, householdId).catch(() => undefined)
		);
	});

	// Someone who paid waits for the plan, not for the prices they just chose from. If Stripe takes too
	// long, the prices are back, and pressing one says that there is a subscription.
	$effect(() => {
		if (!awaitsPayment) return;
		const timer = setTimeout(() => (awaitsPayment = false), CHECKOUT_WEBHOOK_WAIT_MS);
		return () => clearTimeout(timer);
	});
	/** Someone else's plan runs, so what this person just paid goes back, and they stay to read that. */
	const paidTwice = $derived(
		paid && plan.hasPlan && !!capability?.subscriberUserId && !ownsBilling
	);
	const paidBackText = (refund: Refund) =>
		`${m.billing_checkout_already_subscribed()} ${m.billing_refund_coming({ amount: moneyText(refund) })}`;
	$effect(() => {
		if (paid && plan.hasPlan && !paidTwice) untrack(onstarted);
	});

	/**
	 * Runs what a button does. The buttons stay off when it leaves the page. Otherwise the focus stays
	 * on the button, or goes to the heading when the button is gone.
	 */
	const run = async (action: () => Promise<'leaves' | void>) => {
		const pressed = document.activeElement;
		busy = true;
		problem = null;
		if ((await action()) === 'leaves') return;
		busy = false;
		await tick();
		if (document.activeElement === document.body) {
			(pressed instanceof HTMLElement && pressed.isConnected ? pressed : heading)?.focus();
		}
	};

	/** Someone with invoices that Stripe's page leaves out sees those first, unless they go `straight` on. */
	const openPortal = async ({ straight = false } = {}): Promise<'leaves' | void> => {
		try {
			const { url, invoices } = await openBillingPortal(database, profileId, householdId);
			if (invoices?.length && !straight) {
				ownInvoices = invoices;
				invoicesOpen = true;
				return;
			}
			window.location.assign(url);
			return 'leaves';
		} catch {
			problem = m.billing_portal_failed();
		}
	};

	const checkout = (priceId: string) =>
		run(async () => {
			try {
				const { url } = await beginCheckout(database, profileId, householdId, priceId, from);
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
				// Someone else may have started it since this page opened, so it shows how that stands.
				if (subscribed) await load();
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
			if (projection?.capability.state === 'enabled') {
				onstarted();
				return 'leaves';
			}
			if (projection?.newPlanRefused) return;
			problem = started ? m.billing_plans_load_failed() : m.billing_trial_failed();
		});

	/** Changes the running plan, and shows how it stands then. Also after a failure, to be sure. */
	const change = (request: () => Promise<unknown>) =>
		run(async () => {
			const failed = await request().then(
				() => false,
				() => true
			);
			await load();
			if (failed) problem = m.billing_change_failed();
		});
	const cancelPlan = (cancel: boolean) =>
		change(() => setPlanCancellation(database, profileId, householdId, cancel));
	const choose = (priceId: string) => {
		if (switches) void change(() => switchPlan(database, profileId, householdId, priceId));
		else void (plan.trialAvailable ? trial : checkout)(priceId);
	};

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
		running={switches && capability
			? {
					priceId: capability.stripePriceId,
					nextPriceId: capability.scheduledPriceId,
					ends: capability.cancelAtPeriodEnd
				}
			: null}
		disabled={busy || !online || refused}
		onchoose={choose}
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

<section class="grid grid-cols-1 content-start gap-8" {@attach keepsHeight}>
	<div class="grid gap-2">
		<h2
			bind:this={heading}
			tabindex="-1"
			class="text-2xl leading-tight tracking-tight text-pretty wrap-anywhere"
		>
			{householdName}
		</h2>
		{#if plan.localOnly}
			<OnlyOnDevice {householdName} {signInHref} />
		{:else if offersPlan}
			<!-- What you get keeps its room when it gives way, so nothing moves. -->
			<div class="grid max-w-prose text-base text-pretty *:[grid-area:1/1]">
				<p class={{ invisible: refused }}>{m.billing_what_you_get()}</p>
				{#if refused}
					<p role="status">
						{refusal[0]}<a class="underline underline-offset-4" href="mailto:{supportEmail}"
							>{supportEmail}</a
						>{refusal[1]}
					</p>
				{/if}
			</div>
		{:else}
			<p role="status" class="text-base font-semibold">{planStatus(plan)}</p>
			{#if switches}
				<!-- As tall as the longest of what it can say, so a switch or an answer moves nothing. -->
				<div class="grid max-w-prose text-base text-pretty *:[grid-area:1/1]">
					{#each [m.billing_grace_notice(), longestAfterTrial] as text (text)}
						<p class="invisible" aria-hidden="true">{text}</p>
					{/each}
					<p>{outlook}</p>
				</div>
			{:else if outlook}
				<p class="max-w-prose text-base text-pretty">{outlook}</p>
			{:else if !plan.hasPlan && !plan.canManage}
				<p class="max-w-prose text-base text-pretty wrap-anywhere">{whoCanStart(plan)}</p>
			{/if}
		{/if}
	</div>

	{#if offersPlan || switches}
		<div class="grid grid-cols-1 gap-5">
			{#if online && signInHref}
				{@render insteadOfPrices(m.billing_sign_in_to_choose(), 'signIn')}
			{:else if online && awaitsPayment}
				{@render insteadOfPrices(m.billing_opening())}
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
			<PlanTerms />
		</div>
	{/if}

	{#if ownsBilling}
		<div class="flex flex-wrap gap-2">
			<Button variant="secondary" disabled={busy} onclick={() => void run(() => openPortal())}
				>{m.billing_payment_and_invoices()}</Button
			>
			<Button
				variant="secondary"
				class={[!canCancel && 'invisible']}
				disabled={busy || !online || !canCancel}
				onclick={() => {
					// Without a paid period left there is nothing to undo it in, so it asks first.
					if (switches) void cancelPlan(!canKeep);
					else endsNowOpen = true;
				}}
			>
				<span class="grid *:[grid-area:1/1]">
					<span class={{ invisible: canKeep }}>{m.billing_cancel_plan()}</span>
					<span class={{ invisible: !canKeep }}>{m.billing_keep_plan()}</span>
				</span>
			</Button>
		</div>
		<!-- Its room is kept when there is nobody to take over, or a new device doesn't know them yet. -->
		<div
			class={['flex flex-wrap items-end gap-2', transferCandidates.length === 0 && 'invisible']}
			inert={transferCandidates.length === 0}
		>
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

	{#if plan.canManage}
		<!-- Room for the terms of the trial, or for what went wrong. -->
		<div class="grid text-sm *:[grid-area:1/1]">
			{#each possibleProblems as text (text)}
				<p class="invisible" aria-hidden="true">{text()}</p>
			{/each}
			{#if offersPlan}
				<p class="invisible text-base" aria-hidden="true">{trialTerms}</p>
			{/if}
			{#if paid}
				<!-- As wide as any amount, so the answer moves nothing. -->
				<p class="invisible text-base" aria-hidden="true">
					{paidBackText({ amountMinor: 99_999, currency: 'eur' })}
				</p>
			{/if}
			{#if problem}
				<p class="text-destructive" role="alert" {@attach intoView}>{problem}</p>
			{:else if paidTwice && plan.paidBack}
				<p class="text-base" role="status">{paidBackText(plan.paidBack)}</p>
			{:else if offersPlan && !online && pricing.length > 0 && !refused}
				<p class="text-muted-foreground" role="status">{m.billing_start_when_online()}</p>
			{:else if offersPlan && pricing.length > 0 && plan.trialAvailable && !signInHref && !awaitsPayment}
				<p class="text-base">{trialTerms}</p>
			{/if}
		</div>
	{/if}

	<!-- Last, so nothing moves when the server says that the time for it is over. -->
	{#if capability && (pays || withdrew)}
		<PlanWithdrawal
			{database}
			{profileId}
			{householdId}
			{householdName}
			{person}
			{capability}
			disabled={busy || !online}
			onwithdrawn={() => {
				withdrew = true;
				return load();
			}}
		/>
	{/if}
</section>

<DeleteConfirmDialog
	bind:open={endsNowOpen}
	title={m.billing_cancel_plan()}
	description={m.billing_cancel_now()}
	confirmLabel={m.billing_cancel_plan()}
	cancelLabel={m.billing_keep_plan()}
	onconfirm={async () => {
		await cancelPlan(true);
		endsNowOpen = false;
	}}
/>

<OwnInvoicesDialog
	bind:open={invoicesOpen}
	invoices={ownInvoices}
	ondetails={() => {
		invoicesOpen = false;
		// Asked again, because Stripe's address only works for a few minutes.
		void run(() => openPortal({ straight: true }));
	}}
/>
