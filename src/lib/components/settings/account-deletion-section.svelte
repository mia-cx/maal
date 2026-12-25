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
	import DeleteConfirmDialog from '$lib/components/delete-confirm-dialog.svelte';
	import { intoView } from '$lib/components/into-view.js';
	import { Button } from '$lib/components/ui/button/index.js';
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

<section aria-label="Delete account" class="grid justify-items-start gap-4">
	{#if recoverableUntil && restorable}
		<p class="text-base font-medium">
			This account will be deleted on {formatDeletionDate(recoverableUntil)}.
		</p>
		<Button disabled={pending} onclick={() => void restore()}>
			{pending ? 'Restoring…' : 'Restore account'}
		</Button>
	{:else if recoverableUntil}
		<p class="max-w-prose text-base text-pretty">
			This account was deleted on {formatDeletionDate(recoverableUntil)}. Its data on this device
			stays until you remove the profile.
		</p>
	{:else if signInHref}
		<Button variant="secondary" href={signInHref}>Sign in to delete account</Button>
	{:else}
		<Button
			variant="destructive"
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
		<p class="text-sm text-destructive" role="alert" {@attach intoView}>{error}</p>
		{#if signInHref}
			<Button variant="secondary" href={signInHref}>Sign in</Button>
		{/if}
	{/if}
</section>

<DeleteConfirmDialog
	bind:open={confirmOpen}
	title={`Delete the account of ${profile.displayName}?`}
	description="Sync and MCP access stop now, on every device. You can restore the account for 30 days. After that, your recipes, preferences, and check-ins are deleted for good. Other members of your household keep the meals you planned."
	confirmLabel="Delete account"
	busy={pending}
	{error}
	status={exported}
	onconfirm={deleteAccount}
>
	{#snippet extra()}
		<Button
			class="sm:me-auto"
			variant="secondary"
			disabled={pending}
			onclick={() => void exportData()}>Export data first</Button
		>
	{/snippet}
</DeleteConfirmDialog>
