<script lang="ts">
	import {
		accountRequestMessage,
		formatDeletionDate,
		requestAccountDeletion,
		restoreAccount
	} from '$lib/client/account-deletion.js';
	import type { MaalDatabase } from '$lib/client/local/database.js';
	import type { AuthSlotRecord } from '$lib/client/local/records.js';
	import { downloadPortableArchive, exportedMessage } from '$lib/client/portability/download.js';
	import { Button } from '$lib/components/ui/button/index.js';
	import * as Dialog from '$lib/components/ui/dialog/index.js';
	import type { Profile } from '$lib/domain/household/contracts.js';

	let {
		database,
		profile,
		slot,
		signInHref
	}: {
		database: MaalDatabase;
		profile: Profile;
		slot: AuthSlotRecord;
		signInHref: string | null;
	} = $props();

	let confirmOpen = $state(false);
	let pending = $state(false);
	let error = $state<string | null>(null);
	let exported = $state<string | null>(null);

	const recoverableUntil = $derived(
		slot.accountRecoverableUntil ? new Date(slot.accountRecoverableUntil) : null
	);
	const restorable = $derived(recoverableUntil !== null && recoverableUntil > new Date());

	const run = async (action: () => Promise<void>, describe: (cause: unknown) => string) => {
		pending = true;
		error = null;
		exported = null;
		try {
			await action();
		} catch (cause) {
			error = describe(cause);
		} finally {
			pending = false;
		}
	};
	const exportData = () =>
		run(
			async () => {
				exported = exportedMessage(await downloadPortableArchive(database, profile.profileId));
			},
			() => 'Your data couldn’t be exported. Try again.'
		);
	const deleteAccount = () =>
		run(async () => {
			await requestAccountDeletion(database, slot);
			confirmOpen = false;
		}, accountRequestMessage);
	const restore = () => run(() => restoreAccount(database, slot), accountRequestMessage);
</script>

<section
	aria-label="Delete account"
	class="mt-5 grid max-w-lg gap-3 border-t border-border pt-4 text-sm"
>
	{#if recoverableUntil && restorable}
		<p class="text-xs text-muted-foreground">
			This account will be deleted on {formatDeletionDate(recoverableUntil)}.
		</p>
		<Button class="w-fit" size="sm" disabled={pending} onclick={() => void restore()}>
			{pending ? 'Restoring…' : 'Restore account'}
		</Button>
	{:else if recoverableUntil}
		<p class="text-xs text-muted-foreground">
			This account was deleted on {formatDeletionDate(recoverableUntil)}. Its data on this device
			stays until you remove the profile.
		</p>
	{:else if signInHref}
		<Button class="w-fit" variant="secondary" size="sm" href={signInHref}>
			Sign in to delete account
		</Button>
	{:else}
		<Button
			class="w-fit"
			variant="destructive"
			size="sm"
			onclick={() => {
				error = null;
				exported = null;
				confirmOpen = true;
			}}
		>
			Delete account
		</Button>
	{/if}
	{#if error && !confirmOpen}
		<p class="text-xs text-destructive" role="alert">{error}</p>
		{#if signInHref}
			<Button class="w-fit" variant="secondary" size="sm" href={signInHref}>Sign in</Button>
		{/if}
	{/if}
</section>

<Dialog.Root bind:open={confirmOpen}>
	<Dialog.Content class="sm:max-w-md">
		<Dialog.Header>
			<Dialog.Title>Delete the account of {profile.displayName}?</Dialog.Title>
			<Dialog.Description>
				Sync and MCP access stop now, on every device. You can restore the account for 30 days.
				After that, your recipes, preferences, and check-ins are deleted for good. Other members of
				your household keep the meals you planned.
			</Dialog.Description>
		</Dialog.Header>
		{#if error}<p class="text-sm text-destructive" role="alert">{error}</p>{/if}
		{#if exported}<p class="text-sm" role="status">{exported}</p>{/if}
		<Dialog.Footer>
			<Button
				class="sm:me-auto"
				variant="secondary"
				disabled={pending}
				onclick={() => void exportData()}>Export data first</Button
			>
			<Button variant="ghost" disabled={pending} onclick={() => (confirmOpen = false)}>
				Cancel
			</Button>
			<Button variant="destructive" disabled={pending} onclick={() => void deleteAccount()}>
				Delete account
			</Button>
		</Dialog.Footer>
	</Dialog.Content>
</Dialog.Root>
