<script lang="ts">
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import { liveQuery } from 'dexie';
	import { onMount } from 'svelte';

	import { readHouseholdPlan, readOtherManagers } from '$lib/client/household-plan.js';
	import { getBrowserDatabase } from '$lib/client/local/browser.js';
	import type { MaalDatabase } from '$lib/client/local/database.js';
	import { readOpenHousehold } from '$lib/client/local/open-household.js';
	import HouseholdPlan from '$lib/components/billing/household-plan.svelte';
	import OpeningPlace from '$lib/components/opening-place.svelte';
	import PageHeader from '$lib/components/page-header.svelte';
	import SignInPlace from '$lib/components/sign-in-place.svelte';
	import { signInAgainHref } from '$lib/components/sign-in-href.js';
	import { planPlace, planPlaceAddress } from '$lib/domain/billing/plan-places.js';
	import * as m from '$lib/paraglide/messages.js';

	/** Everything the first paint needs, read at once. */
	const readScreen = async (database: MaalDatabase) => {
		const open = await readOpenHousehold(database);
		const { profileId, householdId } = open;
		if (!profileId || !householdId) return { database, open, current: null };
		const [profile, household, slot] = await Promise.all([
			database.profiles.get(profileId),
			database.households.get(householdId),
			database.authSlots.where('profileId').equals(profileId).first()
		]);
		if (!profile || !household) return { database, open, current: null };
		const [plan, managers] = await Promise.all([
			readHouseholdPlan(database, householdId, profile.workosUserId),
			readOtherManagers(database, householdId, profile.workosUserId)
		]);
		return { database, open, current: plan && { profile, household, slot, plan, managers } };
	};

	let screen = $state.raw<Awaited<ReturnType<typeof readScreen>> | null>(null);
	let error = $state<string | null>(null);

	const from = $derived(planPlace(page.url.searchParams.get('from')));
	// Nowhere to start a plan yet. Onboarding makes the household and starts its trial in one step.
	const needsHousehold = $derived(
		screen !== null && screen.open.canOnboard && !screen.open.householdId
	);
	$effect(() => {
		if (needsHousehold) void goto(resolve('/onboarding'), { replaceState: true });
	});

	onMount(() => {
		let unsubscribe: (() => void) | null = null;
		void getBrowserDatabase()
			.then((database) => {
				// Dexie only follows every read of a query that is `async` itself.
				const subscription = liveQuery(async () => readScreen(database)).subscribe({
					next: (next) => (screen = next),
					error: () => (error = m.billing_local_data_unavailable())
				});
				unsubscribe = () => subscription.unsubscribe();
			})
			.catch(() => {
				error = m.billing_local_data_unavailable();
			});
		return () => unsubscribe?.();
	});
</script>

<svelte:head><title>{m.billing_plan()} · Maal</title></svelte:head>

{#if screen && !needsHousehold}
	{@const { database, open, current } = screen}
	<section class="flex h-full flex-col">
		<PageHeader title={m.billing_plan()} />
		{#if current}
			{@const { profile, household, plan } = current}
			<div class="min-h-0 flex-1 overflow-x-hidden overflow-y-auto">
				<div class="mx-auto w-full max-w-3xl px-4 pt-6 pb-24 @min-[52rem]/dashboard-main:px-8">
					{#key `${profile.profileId}:${household.householdId}`}
						<HouseholdPlan
							{database}
							profileId={profile.profileId}
							householdId={household.householdId}
							householdName={household.name}
							workosUserId={profile.workosUserId}
							person={{ name: profile.displayName, email: profile.email }}
							{plan}
							signInHref={signInAgainHref(
								profile,
								current.slot,
								// This household can't have a plan, so the way to one is a new household.
								plan.localOnly ? '/onboarding?new=1' : `/subscribe?from=${from}`
							)}
							transferCandidates={current.managers
								.filter(({ roleSlug }) => roleSlug === 'admin')
								.map(({ workosUserId, name }) => ({ workosUserId, name: name ?? workosUserId }))}
							{from}
							paid={page.url.searchParams.get('billing') === 'checkout-success'}
							onstarted={() => void goto(resolve(planPlaceAddress(from)), { replaceState: true })}
						/>
					{/key}
				</div>
			</div>
		{:else}
			<div class="grid min-h-0 flex-1 place-items-center overflow-y-auto pb-20">
				<SignInPlace title={m.billing_sign_in_to_choose()} slotId={open.reauthSlotId} {database} />
			</div>
		{/if}
	</section>
{:else}
	<OpeningPlace {error} />
{/if}
