<script lang="ts">
	import { onMount } from 'svelte';

	import type { AuthSlotRecord } from '$lib/client/local/records.js';
	import { makeNewReferralLink, readReferrals } from '$lib/client/referrals.js';
	import DeleteConfirmDialog from '$lib/components/delete-confirm-dialog.svelte';
	import ProfileAvatar from '$lib/components/profile-avatar.svelte';
	import SettingsGroup from '$lib/components/settings-group.svelte';
	import CopyField from '$lib/components/settings/copy-field.svelte';
	import { Button } from '$lib/components/ui/button/index.js';
	import { PERSONAL_PLACES, type ReferralSummary } from '$lib/domain/referrals.js';
	import * as m from '$lib/paraglide/messages.js';

	/**
	 * Someone's invite link, and a table with a seat for each person it lets in. Everything has its
	 * size before the server answers, so nothing below it moves.
	 */
	let { slot }: { slot: Pick<AuthSlotRecord, 'authSlotId'> } = $props();

	let summary = $state.raw<ReferralSummary | null>(null);
	let loadFailed = $state(false);
	let confirmOpen = $state(false);
	let confirmError = $state<string | null>(null);

	const link = $derived(summary ? `${location.origin}/invite/${summary.code}` : '');
	const taken = $derived(summary ? summary.joined.length + summary.waiting : 0);
	const placesLeft = $derived(PERSONAL_PLACES - taken);
	const seats = $derived(
		Array.from({ length: PERSONAL_PLACES }, (_, seat) => {
			if (!summary || seat >= taken) return { kind: 'free' as const };
			return seat < summary.joined.length
				? { kind: 'joined' as const, name: summary.joined[seat] ?? null }
				: { kind: 'waiting' as const };
		})
	);

	onMount(async () => {
		try {
			summary = await readReferrals(slot);
		} catch {
			loadFailed = true;
		}
	});

	const makeNewLink = async () => {
		confirmError = null;
		try {
			summary = await makeNewReferralLink(slot);
			confirmOpen = false;
		} catch {
			confirmError = m.referral_new_link_failed();
		}
	};
</script>

<SettingsGroup title={m.referral_title()}>
	<CopyField label={m.referral_link()} value={link} />
	<ul class="grid max-w-sm grid-cols-5 gap-2" aria-label={m.referral_places()}>
		{#each seats as seat, index (index)}
			<li
				class="grid min-w-0 justify-items-start gap-1.5 text-xs leading-tight"
				aria-hidden={seat.kind === 'free'}
			>
				{#if seat.kind === 'joined'}
					<ProfileAvatar name={seat.name ?? ''} />
				{:else}
					<span
						class={[
							'size-10 rounded-full border-2 border-border',
							seat.kind === 'waiting' ? 'bg-field' : 'border-dashed'
						]}
					></span>
				{/if}
				<span
					class={[
						'line-clamp-2 h-[2lh] w-full wrap-anywhere',
						seat.kind === 'waiting' && 'text-muted-foreground'
					]}
				>
					{#if seat.kind === 'joined'}
						{seat.name ?? m.referral_joined()}
					{:else if seat.kind === 'waiting'}
						{m.referral_waiting()}
					{/if}
				</span>
			</li>
		{/each}
	</ul>
	<div class="flex min-h-11 flex-wrap items-center justify-between gap-x-4 gap-y-2">
		{#if loadFailed}
			<p class="text-sm text-destructive" role="alert">{m.referral_load_failed()}</p>
		{:else}
			<p>
				{#if summary}
					{placesLeft === 0
						? m.referral_places_left_none()
						: placesLeft === 1
							? m.referral_places_left_one()
							: m.referral_places_left_many({ count: placesLeft })}
				{/if}
			</p>
			<Button
				variant="secondary"
				size="sm"
				class="ml-auto"
				disabled={!summary}
				onclick={() => {
					confirmError = null;
					confirmOpen = true;
				}}
			>
				{m.referral_new_link()}
			</Button>
		{/if}
	</div>
</SettingsGroup>

<DeleteConfirmDialog
	bind:open={confirmOpen}
	title={m.referral_new_link_title()}
	description={m.referral_new_link_description()}
	confirmLabel={m.referral_new_link()}
	error={confirmError}
	onconfirm={makeNewLink}
/>
