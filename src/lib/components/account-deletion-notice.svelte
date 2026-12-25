<script lang="ts">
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

{#if slot && recoverableUntil}
	{@const current = slot}
	<aside
		class="fixed right-3 bottom-3 z-[100] grid w-[min(24rem,calc(100vw-1.5rem))] gap-3 rounded-xl border bg-popover p-3 text-popover-foreground shadow-lg"
		aria-live="polite"
		data-testid="account-deletion-notice"
	>
		<div class="grid gap-1">
			{#if restorable}
				<p class="text-sm font-medium">
					This account will be deleted on {formatDeletionDate(recoverableUntil)}
				</p>
				<p class="text-xs text-muted-foreground">Sync is off. Restore the account to sync again.</p>
			{:else}
				<p class="text-sm font-medium">
					This account was deleted on {formatDeletionDate(recoverableUntil)}
				</p>
				<p class="text-xs text-muted-foreground">
					Sync is off. Your data on this device stays until you remove the profile.
				</p>
			{/if}
			{#if error}<p class="text-xs text-destructive" role="alert">{error}</p>{/if}
		</div>
		<div class="flex gap-2">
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
		</div>
	</aside>
{:else}
	{@render children?.()}
{/if}
