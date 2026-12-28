<script lang="ts">
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import { liveQuery } from 'dexie';
	import { onMount } from 'svelte';

	import { getBrowserDatabase } from '$lib/client/local/browser.js';
	import type { MaalDatabase } from '$lib/client/local/database.js';
	import { listHouseholdsForProfile } from '$lib/client/local/households.js';
	import { readActiveProfile, readLockedActiveProfile } from '$lib/client/local/profiles.js';
	import HouseholdOnboarding from '$lib/components/household/household-onboarding.svelte';
	import EmptyPlace from '$lib/components/empty-place.svelte';
	import OpeningPlace from '$lib/components/opening-place.svelte';
	import { signInHref } from '$lib/components/sign-in-href.js';
	import { Button } from '$lib/components/ui/button';
	import * as m from '$lib/paraglide/messages.js';

	let onboarding = $state<{
		database: MaalDatabase;
		profileId: string;
		defaultHouseholdName: string;
		hasHouseholds: boolean;
	}>();
	let error = $state(false);
	let signInAt = $state<string | null>(null);
	let busy = $state(false);

	onMount(() => {
		const creatingAdditionalHousehold = page.url.searchParams.get('new') === '1';
		const subscription = liveQuery(async () => {
			const database = await getBrowserDatabase();
			const profile = await readActiveProfile(database);
			const signIn = (slotId?: string) =>
				({
					destination: 'sign-in',
					href: signInHref(
						slotId,
						creatingAdditionalHousehold ? '/onboarding?new=1' : '/onboarding'
					)
				}) as const;
			if (!profile) return signIn();
			if (await readLockedActiveProfile(database)) return { destination: 'plan' } as const;
			const households = await listHouseholdsForProfile(database, profile.profileId);
			if (households.length && !creatingAdditionalHousehold)
				return { destination: 'has-household' } as const;
			const slot = await database.authSlots.where('profileId').equals(profile.profileId).first();
			if (
				(profile.authState !== 'authenticated' && profile.authState !== 'stale') ||
				slot?.sessionState !== 'authenticated'
			)
				// Also just after signing in, until the new session is stored here.
				return signIn(slot?.sessionState === 'revoked' ? undefined : slot?.authSlotId);
			return {
				destination: 'onboarding',
				database,
				profileId: profile.profileId,
				hasHouseholds: households.length > 0,
				defaultHouseholdName: m.household_kitchen_of({
					name: profile.displayName || profile.email?.split('@')[0] || ''
				})
			} as const;
		}).subscribe({
			next: (state) => {
				if (state.destination === 'onboarding') onboarding = state;
				else if (state.destination === 'sign-in') {
					onboarding = undefined;
					signInAt = state.href;
				} else if (state.destination === 'plan' || !busy) {
					void goto(resolve('/plan'), { replaceState: true });
				}
			},
			error: () => {
				error = true;
			}
		});
		return () => subscription.unsubscribe();
	});
</script>

<svelte:head><title>{m.household_set_up_your_household()} · Maal</title></svelte:head>

{#if onboarding}
	{#key onboarding.profileId}
		<HouseholdOnboarding
			database={onboarding.database}
			profileId={onboarding.profileId}
			defaultHouseholdName={onboarding.defaultHouseholdName}
			hasHouseholds={onboarding.hasHouseholds}
			standalone
			bind:busy
			oncomplete={(_, trialStarted) =>
				goto(
					resolve(
						trialStarted === undefined
							? '/plan'
							: trialStarted
								? '/plan?trial=started'
								: '/household#plan'
					)
				)}
		/>
	{/key}
{:else if signInAt}
	<main class="grid min-h-above-notice place-items-center bg-background text-foreground">
		<EmptyPlace title={m.household_sign_in_to_set_up()} level={1}>
			<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- the address is on the Worker -->
			<Button href={signInAt}>{m.app_sign_in()}</Button>
		</EmptyPlace>
	</main>
{:else}
	<OpeningPlace error={error ? m.billing_local_data_unavailable() : null} />
{/if}
