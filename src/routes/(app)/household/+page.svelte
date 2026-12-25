<script lang="ts">
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import { liveQuery } from 'dexie';
	import { onMount } from 'svelte';

	import { getBrowserDatabase } from '$lib/client/local/browser.js';
	import { activeHouseholdKey } from '$lib/client/local/profiles.js';
	import type { MaalDatabase } from '$lib/client/local/database.js';
	import HouseholdOnboarding from '$lib/components/household/household-onboarding.svelte';
	import HouseholdSettings from '$lib/components/household/household-settings.svelte';
	import NoticeStrip from '$lib/components/notice-strip.svelte';
	import OpeningPlace from '$lib/components/opening-place.svelte';
	import PageHeader from '$lib/components/page-header.svelte';
	import PortableDataDialog from '$lib/components/portable-data-dialog.svelte';
	import SignInPlace from '$lib/components/sign-in-place.svelte';
	import * as m from '$lib/paraglide/messages.js';

	let database = $state<MaalDatabase | null>(null);
	let activeProfileId = $state<string | null>(null);
	let activeHouseholdId = $state<string | null>(null);
	let canOnboard = $state(false);
	let reauthSlotId = $state<string | null>(null);
	let error = $state<string | null>(null);
	let exportOpen = $state(false);
	let mealsMissingFromCopy = $state(0);

	// `?create=1` (team switcher) and `?join=<code>` (shared invite link) open onboarding even when
	// the profile already has a household.
	const inviteCode = $derived(page.url.searchParams.get('join') ?? '');
	const onboarding = $derived(page.url.searchParams.has('create') || inviteCode !== '');

	onMount(() => {
		let unsubscribe: (() => void) | null = null;
		void getBrowserDatabase()
			.then((local) => {
				const subscription = liveQuery(async () => {
					const profileState = await local.uiState.get('activeProfileId');
					const profileId = typeof profileState?.value === 'string' ? profileState.value : null;
					if (!profileId) {
						return { profileId: null, householdId: null, canOnboard: false, reauthSlotId: null };
					}
					const profile = await local.profiles.get(profileId);
					const slot = await local.authSlots.where('profileId').equals(profileId).first();
					const authentication = {
						canOnboard:
							(profile?.authState === 'authenticated' || profile?.authState === 'stale') &&
							slot?.sessionState === 'authenticated',
						// Sign-out removes the server identity binding, so revoked slots need a fresh sign-in.
						reauthSlotId:
							profile && profile.authState !== 'signedOut' && slot?.sessionState !== 'revoked'
								? (slot?.authSlotId ?? null)
								: null
					};
					const householdState = await local.uiState.get(activeHouseholdKey(profileId));
					if (typeof householdState?.value === 'string') {
						return { profileId, householdId: householdState.value, ...authentication };
					}
					const firstMembership = profile
						? await local.memberships
								.where('workosUserId')
								.equals(profile.workosUserId)
								.filter(({ status }) => status !== 'revoked')
								.first()
						: null;
					return {
						profileId,
						householdId: firstMembership?.householdId ?? null,
						...authentication
					};
				}).subscribe((value) => {
					activeProfileId = value.profileId;
					activeHouseholdId = value.householdId;
					canOnboard = value.canOnboard;
					reauthSlotId = value.reauthSlotId;
					database = local;
				});
				unsubscribe = () => subscription.unsubscribe();
			})
			.catch(() => {
				error = 'Local data could not be opened. Recovery may be required.';
			});
		return () => unsubscribe?.();
	});
</script>

<svelte:head><title>Household · Maal</title></svelte:head>

{#if database}
	<section class="flex h-svh flex-col">
		{#if !canOnboard && (onboarding || !activeHouseholdId)}
			<PageHeader title={m.app_household()} />
			<div class="grid min-h-0 flex-1 place-items-center overflow-y-auto pb-20">
				<SignInPlace
					title={inviteCode ? m.household_sign_in_to_join() : m.household_sign_in_to_set_up()}
					slotId={reauthSlotId}
				/>
			</div>
		{:else if activeProfileId && (onboarding || !activeHouseholdId)}
			<PageHeader title={m.app_household()} />
			<div class="min-h-0 flex-1 overflow-y-auto">
				{#key `${activeProfileId}:${inviteCode}`}
					<HouseholdOnboarding
						{database}
						profileId={activeProfileId}
						{inviteCode}
						oncomplete={() => goto(resolve('/household'))}
					/>
				{/key}
			</div>
		{:else if activeProfileId && activeHouseholdId}
			<PortableDataDialog {database} profileId={activeProfileId} bind:open={exportOpen} />
			{#if mealsMissingFromCopy > 0}
				<div class="pt-3">
					<NoticeStrip>
						<p>
							{mealsMissingFromCopy === 1
								? '1 meal is left out of the copy because of damage.'
								: `${mealsMissingFromCopy} meals are left out of the copy because of damage.`}
						</p>
					</NoticeStrip>
				</div>
			{/if}
			{#key `${activeProfileId}:${activeHouseholdId}`}
				<PageHeader title={m.app_household()} />
				<div class="min-h-0 flex-1 overflow-y-auto">
					<HouseholdSettings
						{database}
						profileId={activeProfileId}
						householdId={activeHouseholdId}
						onexport={() => {
							exportOpen = true;
						}}
						oncopy={(leftOutMealCount) => {
							mealsMissingFromCopy = leftOutMealCount;
						}}
					/>
				</div>
			{/key}
		{/if}
	</section>
{:else}
	<OpeningPlace {error} />
{/if}
