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
	import * as m from '$lib/paraglide/messages.js';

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
			() => m.data_export_failed()
		);
	const deleteAccount = () =>
		run(async () => {
			await requestAccountDeletion(database, slot);
			confirmOpen = false;
		}, accountRequestMessage);
	const restore = () => run(() => restoreAccount(database, slot), accountRequestMessage);
</script>

<section aria-label={m.deletion_delete()} class="grid justify-items-start gap-4">
	{#if recoverableUntil && restorable}
		<p class="text-base font-medium">
			{m.deletion_will_be_deleted({ date: formatDeletionDate(recoverableUntil) })}
		</p>
		<Button disabled={pending} onclick={() => void restore()}>
			{pending ? m.deletion_restoring() : m.deletion_restore()}
		</Button>
	{:else if recoverableUntil}
		<p class="max-w-prose text-base text-pretty">
			{m.deletion_was_deleted({ date: formatDeletionDate(recoverableUntil) })}.
			{m.deletion_data_stays()}
		</p>
	{:else if signInHref}
		<Button variant="secondary" href={signInHref}>{m.deletion_sign_in_first()}</Button>
	{:else}
		<Button
			variant="destructive"
			onclick={() => {
				error = null;
				exported = null;
				confirmOpen = true;
			}}
		>
			{m.deletion_delete()}
		</Button>
	{/if}
	{#if error && !confirmOpen}
		<p class="text-sm text-destructive" role="alert" {@attach intoView}>{error}</p>
		{#if signInHref}
			<Button variant="secondary" href={signInHref}>{m.app_sign_in()}</Button>
		{/if}
	{/if}
</section>

<DeleteConfirmDialog
	bind:open={confirmOpen}
	title={m.deletion_title({ name: profile.displayName })}
	description={m.deletion_explained()}
	confirmLabel={m.deletion_delete()}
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
			onclick={() => void exportData()}>{m.data_export_first()}</Button
		>
	{/snippet}
</DeleteConfirmDialog>
