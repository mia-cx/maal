<script lang="ts">
	import { page } from '$app/state';
	import { liveQuery } from 'dexie';
	import type { Snippet } from 'svelte';

	import {
		accountRequestMessage,
		formatDeletionDate,
		restoreAccount
	} from '$lib/client/account-deletion.js';
	import type { MaalDatabase } from '$lib/client/local/database.js';
	import { readActiveProfile } from '$lib/client/local/profiles.js';
	import type { AuthSlotRecord } from '$lib/client/local/records.js';
	import NoticeCard from '$lib/components/notice-card.svelte';
	import { Button } from '$lib/components/ui/button/index.js';

	/**
	 * Explains why sync stopped when the active profile's account is being deleted, or was. Shows
	 * `children`, which take the same corner, when there is nothing to explain.
	 */
	let { database, children }: { database: MaalDatabase; children?: Snippet } = $props();

	let slot = $state<AuthSlotRecord | null>(null);
	let pending = $state(false);
	let error = $state<string | null>(null);

	const dismissedKey = (profileId: string) => `accountDeletionDismissed:${profileId}`;
	const recoverableUntil = $derived(
		slot?.accountRecoverableUntil ? new Date(slot.accountRecoverableUntil) : null
	);
	const restorable = $derived(recoverableUntil !== null && recoverableUntil > new Date());
	/** The account settings say the same, with the same button. */
	const saidInSettings = $derived(page.url.searchParams.get('settings') === 'account');

	$effect(() => {
		const opened = database;
		const subscription = liveQuery(async () => {
			const profile = await readActiveProfile(opened);
			if (!profile) return null;
			const [found, dismissed] = await Promise.all([
				opened.authSlots.where('profileId').equals(profile.profileId).first(),
				opened.uiState.get(dismissedKey(profile.profileId))
			]);
			return found?.accountRecoverableUntil && dismissed?.value !== found.accountRecoverableUntil
				? found
				: null;
		}).subscribe({
			next: (value) => {
				if (value?.authSlotId !== slot?.authSlotId) error = null;
				slot = value;
			},
			error: () => (slot = null)
		});
		return () => subscription.unsubscribe();
	});

	const restore = async (current: AuthSlotRecord) => {
		pending = true;
		error = null;
		try {
			await restoreAccount(database, current);
		} catch (cause) {
			error = accountRequestMessage(cause);
		} finally {
			pending = false;
		}
	};
</script>

{#if slot && recoverableUntil && saidInSettings}
	<!-- Nothing: see above. -->
{:else if slot && recoverableUntil}
	{@const current = slot}
	<NoticeCard
		title={restorable
			? `This account will be deleted on ${formatDeletionDate(recoverableUntil)}`
			: `This account was deleted on ${formatDeletionDate(recoverableUntil)}`}
		data-testid="account-deletion-notice"
	>
		<p>
			{restorable
				? 'Sync is off. Restore the account to sync again.'
				: 'Sync is off. Your data on this device stays until you remove the profile.'}
		</p>
		{#if error}<p class="text-destructive" role="alert">{error}</p>{/if}
		{#snippet actions()}
			{#if restorable}
				<Button size="sm" disabled={pending} onclick={() => void restore(current)}>
					{pending ? 'Restoring…' : 'Restore account'}
				</Button>
			{/if}
			<Button
				variant="secondary"
				size="sm"
				onclick={() =>
					void database.uiState.put({
						key: dismissedKey(current.profileId),
						value: current.accountRecoverableUntil
					})}
			>
				Dismiss
			</Button>
		{/snippet}
	</NoticeCard>
{:else}
	{@render children?.()}
{/if}
