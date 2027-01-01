<script lang="ts">
	import { resolve } from '$app/paths';
	import * as m from '$lib/paraglide/messages.js';
	import { onMount, untrack } from 'svelte';
	import { uuidv7 } from 'uuidv7';

	import {
		createRemoteHousehold,
		fetchHouseholdOnboardingEligibility,
		joinRemoteHousehold
	} from '$lib/client/household-administration.js';
	import type { MaalDatabase } from '$lib/client/local/database.js';
	import PlanTerms from '$lib/components/billing/plan-terms.svelte';
	import { intoView } from '$lib/components/into-view.js';
	import { Button } from '$lib/components/ui/button/index.js';
	import { Input } from '$lib/components/ui/input/index.js';
	import WordmarkLogo from '$lib/components/wordmark-logo.svelte';
	import { MAAL_TRIAL_DAYS } from '$lib/domain/billing/capability.js';

	let {
		database,
		profileId,
		defaultHouseholdName = '',
		inviteCode: initialInviteCode = '',
		standalone = false,
		hasHouseholds = false,
		busy = $bindable(false),
		oncomplete
	}: {
		database: MaalDatabase;
		profileId: string;
		defaultHouseholdName?: string;
		standalone?: boolean;
		hasHouseholds?: boolean;
		busy?: boolean;
		/** Prefills the join field, e.g. from a shared `/invite/<code>` link. */
		inviteCode?: string;
		/** Runs after the new or joined household is committed to Dexie and selected. */
		oncomplete?: (householdId: string, trialStarted?: boolean) => void | Promise<void>;
	} = $props();
	let householdName = $state(untrack(() => defaultHouseholdName));
	let inviteCode = $state(untrack(() => initialInviteCode));
	const invited = $derived(initialInviteCode !== '');
	let error = $state<string | null>(null);
	let trialEligible = $state<boolean | undefined>(undefined);
	// One idempotency key per submitted name, so retrying after a lost response reuses it.
	let createIntent: { name: string; idempotencyKey: string } | null = null;

	onMount(() => {
		if (standalone) {
			void fetchHouseholdOnboardingEligibility(database, profileId)
				.catch(() => false)
				.then((eligible) => {
					trialEligible = eligible;
				});
		}
	});

	const createHousehold = async (event: SubmitEvent) => {
		event.preventDefault();
		const name = householdName.trim();
		if (!name || busy || (standalone && trialEligible === undefined)) return;
		const startTrial = standalone && trialEligible === true;
		if (createIntent?.name !== name) createIntent = { name, idempotencyKey: uuidv7() };
		const { idempotencyKey } = createIntent;
		busy = true;
		error = null;
		let created: Awaited<ReturnType<typeof createRemoteHousehold>>;
		try {
			const profile = await database.profiles.get(profileId);
			if (!profile) throw new Error('profile missing');
			created = await createRemoteHousehold(database, profileId, {
				name,
				locale: profile.locale,
				timezone: profile.timezone,
				idempotencyKey,
				...(startTrial ? { startTrial: true } : {})
			});
		} catch {
			error = m.household_could_not_create_try_again();
			busy = false;
			return;
		}
		createIntent = null;
		try {
			await oncomplete?.(
				created.householdId,
				standalone ? created.trialStarted === true : undefined
			);
		} finally {
			busy = false;
		}
	};

	const joinHousehold = async () => {
		const code = inviteCode.trim();
		if (!code || busy) return;
		busy = true;
		error = null;
		let householdId: string;
		try {
			({ householdId } = await joinRemoteHousehold(database, profileId, code));
		} catch {
			error = m.household_could_not_open_invite();
			busy = false;
			return;
		}
		try {
			await oncomplete?.(householdId);
		} finally {
			busy = false;
		}
	};
</script>

{#snippet create()}
	<form class="grid gap-3" onsubmit={createHousehold}>
		<label class="grid gap-1.5 text-sm font-semibold">
			{m.household_household_name()}
			<Input
				bind:value={householdName}
				autocomplete="organization"
				placeholder={m.household_home()}
			/>
		</label>
		<Button
			type="submit"
			variant={invited ? 'secondary' : 'default'}
			disabled={busy || !householdName.trim() || (standalone && trialEligible === undefined)}
		>
			{busy
				? m.household_creating()
				: trialEligible
					? m.household_create_and_start_trial()
					: m.household_create()}
		</Button>
		{#if standalone}
			<!-- Its room is there before it is known whether they can have a trial. -->
			<div class={['grid gap-1', !trialEligible && 'invisible']}>
				<p class="text-sm">{m.billing_trial_terms({ days: MAAL_TRIAL_DAYS })}</p>
				<PlanTerms />
			</div>
		{/if}
	</form>
{/snippet}

{#snippet join()}
	<form
		class="grid gap-3"
		onsubmit={(event) => {
			event.preventDefault();
			void joinHousehold();
		}}
	>
		<label class="grid gap-1.5 text-sm font-semibold">
			{m.household_invite_code()}
			<Input bind:value={inviteCode} placeholder={m.household_paste_an_invite_code()} />
		</label>
		<Button
			type="submit"
			variant={invited ? 'default' : 'secondary'}
			disabled={busy || !inviteCode.trim()}
		>
			{m.household_join_household()}
		</Button>
	</form>
{/snippet}

<section
	class={[
		'grid justify-items-center overflow-y-auto bg-background px-6 py-10 text-foreground',
		standalone ? 'h-above-notice' : 'min-h-full'
	]}
>
	<div class="my-auto grid w-full max-w-sm gap-9">
		{#if standalone}
			<WordmarkLogo class="h-9 w-auto justify-self-center text-brand" />
		{/if}
		<svelte:element
			this={standalone ? 'h1' : 'h2'}
			class="text-center text-3xl leading-tight tracking-tight text-balance"
		>
			{m.household_set_up_your_household()}
		</svelte:element>

		<!-- Someone who opened an invite came to join, so that goes first. -->
		{#if invited}
			{@render join()}
			{@render create()}
		{:else}
			{@render create()}
			{@render join()}
		{/if}

		{#if error}
			<p class="text-center text-sm text-destructive" role="alert" {@attach intoView}>{error}</p>
		{/if}
		{#if hasHouseholds}
			<Button href={resolve('plan')} variant="ghost" class="justify-self-center">
				{m.household_back_to_meal_plan()}
			</Button>
		{/if}
	</div>
</section>
