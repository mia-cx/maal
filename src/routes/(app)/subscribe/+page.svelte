<script lang="ts">
	import { resolve } from '$app/paths';
	import { liveQuery } from 'dexie';
	import { onMount } from 'svelte';

	import {
		beginCheckout,
		beginTrial,
		openBillingPortal,
		refreshBillingProjection
	} from '$lib/client/billing.js';
	import { getBrowserDatabase } from '$lib/client/local/browser.js';
	import { readPlanGrants } from '$lib/client/plan-grants.js';
	import type { MaalDatabase } from '$lib/client/local/database.js';
	import { activeHouseholdKey } from '$lib/client/local/profiles.js';
	import * as m from '$lib/paraglide/messages.js';
	import BillingPlanPicker from '$lib/components/billing/billing-plan-picker.svelte';
	import EmptyPlace from '$lib/components/empty-place.svelte';
	import { intoView } from '$lib/components/into-view.js';
	import PageHeader from '$lib/components/page-header.svelte';
	import StartPlace from '$lib/components/start-place.svelte';
	import { Button } from '$lib/components/ui/button/index.js';
	import type {
		BillingCapability,
		BillingPrice,
		BillingProjectionEnvelope
	} from '$lib/domain/billing/contracts.js';
	import type { PlanGrant } from '$lib/domain/billing/grants.js';

	type SubscribeView = {
		profileId: string;
		householdId: string;
		householdName: string;
		localOnly: boolean;
		canManage: boolean;
		ownsBilling: boolean;
		capability: BillingCapability | null;
		planGrant: PlanGrant | undefined;
		prices: readonly BillingPrice[];
		trialAvailable: boolean;
	};

	let database = $state<MaalDatabase | null>(null);
	let view = $state<SubscribeView | null>(null);
	let loading = $state(true);
	let busy = $state(false);
	let error = $state<string | null>(null);
	let requestedProjectionFor = $state<string | null>(null);
	const hasPlan = $derived(
		view?.planGrant === 'household' ||
			view?.capability?.state === 'enabled' ||
			view?.capability?.state === 'grace'
	);

	const useProjection = (projection: BillingProjectionEnvelope) => {
		if (!view || projection.capability.householdId !== view.householdId) return;
		view = {
			...view,
			capability: projection.capability,
			planGrant: projection.planGrant,
			prices: projection.prices,
			trialAvailable: projection.trialAvailable
		};
	};

	const readView = async (local: MaalDatabase): Promise<SubscribeView | null> => {
		const active = await local.uiState.get('activeProfileId');
		const profileId = typeof active?.value === 'string' ? active.value : null;
		if (!profileId) return null;
		const profile = await local.profiles.get(profileId);
		if (!profile) return null;
		const householdState = await local.uiState.get(activeHouseholdKey(profileId));
		const householdId = typeof householdState?.value === 'string' ? householdState.value : null;
		if (!householdId) return null;
		const [household, membership, capability, projection, grants] = await Promise.all([
			local.households.get(householdId),
			local.memberships
				.where('[householdId+workosUserId]')
				.equals([householdId, profile.workosUserId])
				.first(),
			local.billingCapabilities.get(householdId),
			local.remoteProjectionMeta.get(`billing:${householdId}`),
			readPlanGrants(local, profile.workosUserId)
		]);
		if (!household) return null;
		const value = projection?.value;
		const canManage =
			household.localOnly ||
			Boolean(
				membership?.status === 'active' &&
				(membership.roleSlug === 'admin' || membership.permissions.includes('households:write'))
			);
		return {
			profileId,
			householdId,
			householdName: household.name,
			localOnly: household.localOnly,
			canManage,
			// The Worker opens the portal only for the billing owner.
			ownsBilling: canManage && capability?.subscriberUserId === profile.workosUserId,
			capability: capability ?? null,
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
	};

	const refresh = async (local: MaalDatabase, current: SubscribeView) => {
		if (current.localOnly || !current.canManage || requestedProjectionFor === current.householdId)
			return;
		requestedProjectionFor = current.householdId;
		busy = true;
		error = null;
		try {
			useProjection(await refreshBillingProjection(local, current.profileId, current.householdId));
		} catch {
			error = m.billing_plans_load_failed();
		} finally {
			busy = false;
		}
	};

	onMount(() => {
		let subscription: { unsubscribe: () => void } | null = null;
		void getBrowserDatabase()
			.then((local) => {
				database = local;
				subscription = liveQuery(() => readView(local)).subscribe({
					next: (next) => {
						view = next;
						loading = false;
						if (next) void refresh(local, next);
					},
					error: () => {
						loading = false;
						error = m.billing_local_details_unreadable();
					}
				});
			})
			.catch(() => {
				loading = false;
				error = m.billing_local_data_unavailable();
			});
		return () => subscription?.unsubscribe();
	});

	const checkout = async (priceId: string) => {
		if (!database || !view) return;
		busy = true;
		error = null;
		try {
			const { url } = await beginCheckout(database, view.profileId, view.householdId, priceId);
			if (url) window.location.assign(url);
			else busy = false;
		} catch {
			error = m.billing_checkout_failed();
			busy = false;
		}
	};

	const trial = async (priceId: string) => {
		if (!database || !view) return;
		busy = true;
		error = null;
		try {
			await beginTrial(database, view.profileId, view.householdId, priceId);
			await refreshBillingProjection(database, view.profileId, view.householdId).then(
				useProjection
			);
		} catch {
			error = m.billing_trial_failed();
		} finally {
			busy = false;
		}
	};

	const portal = async () => {
		if (!database || !view) return;
		busy = true;
		error = null;
		try {
			const { url } = await openBillingPortal(database, view.profileId, view.householdId);
			window.location.assign(url);
		} catch {
			error = m.billing_portal_failed();
			busy = false;
		}
	};
</script>

<svelte:head><title>{m.billing_start_subscription_maal()}</title></svelte:head>

<section class="flex h-full flex-col bg-background text-foreground">
	<PageHeader />
	<div class="grid min-h-0 flex-1 justify-items-center overflow-y-auto px-6 pt-4 pb-20">
		{#if database && !loading && !view}
			<div class="my-auto">
				<StartPlace {database} signInTitle={m.billing_sign_in_to_choose()} />
			</div>
		{:else if view?.localOnly}
			<div class="my-auto">
				<EmptyPlace
					level={1}
					title={m.billing_connect_household_before_subscribing({
						householdName: view.householdName
					})}
				>
					<Button href={resolve('/household')}>{m.household_household_settings()}</Button>
				</EmptyPlace>
			</div>
		{:else if view && !view.canManage}
			<div class="my-auto">
				<EmptyPlace level={1} title={m.billing_manager_required()}>
					<Button variant="secondary" href={resolve('/plan')}>
						{m.household_back_to_meal_plan()}
					</Button>
				</EmptyPlace>
			</div>
		{:else if view && hasPlan}
			<div class="my-auto grid justify-items-center gap-3">
				<EmptyPlace
					level={1}
					title={m.billing_household_has_service({ householdName: view.householdName })}
				>
					{#if view.ownsBilling}
						<Button variant="secondary" disabled={busy} onclick={() => void portal()}>
							{busy ? m.billing_opening() : m.billing_manage_subscriptions()}
						</Button>
					{/if}
					<Button href={resolve('/plan')}>{m.household_back_to_meal_plan()}</Button>
				</EmptyPlace>
				{@render problem()}
			</div>
		{:else}
			<div class="my-auto grid w-full max-w-3xl gap-12">
				<div class="grid gap-3 text-center">
					<h1
						class="text-3xl leading-tight tracking-tight text-balance break-words @min-[52rem]/dashboard-main:text-[2.75rem]"
					>
						{view
							? m.billing_choose_a_plan_for_household({ householdName: view.householdName })
							: m.billing_choose_a_maal_plan()}
					</h1>
					<p class="mx-auto max-w-md text-base text-pretty text-muted-foreground">
						{m.billing_what_you_get()}
					</p>
				</div>
				{#if view && view.prices.length > 0}
					<BillingPlanPicker
						pricing={view.prices}
						trialAvailable={view.trialAvailable}
						disabled={busy}
						onselect={(priceId) => void checkout(priceId)}
						ontrial={(priceId) => void trial(priceId)}
					/>
				{:else if loading || busy}
					<p class="text-center text-base text-muted-foreground" role="status">
						{m.settings_loading_billing()}
					</p>
				{:else}
					<Button
						class="justify-self-center"
						onclick={() => {
							requestedProjectionFor = null;
							const local = database;
							const currentView = view;
							if (local && currentView) void refresh(local, currentView);
						}}>{m.menu_try_again()}</Button
					>
				{/if}
				{@render problem()}
			</div>
		{/if}
	</div>
</section>

{#snippet problem()}
	{#if error}
		<p class="text-center text-base text-destructive" role="alert" {@attach intoView}>{error}</p>
	{/if}
{/snippet}
