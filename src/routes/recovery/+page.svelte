<script lang="ts">
	import { onMount } from 'svelte';
	import type Dexie from 'dexie';
	import DownloadIcon from '@lucide/svelte/icons/download';

	import {
		clearBrowserDatabasePromises,
		clearBrowserRecoveryRequired,
		getBrowserRecoveryDatabase
	} from '$lib/client/local/browser.js';
	import {
		exportRecoveryArchives,
		type RecoveryArchiveExport
	} from '$lib/client/local/recovery-export.js';
	import {
		getRecoveryResetConfirmation,
		resetRecoveredDatabase
	} from '$lib/client/local/recovery.js';
	import { downloadBlob, portableArchiveFileName } from '$lib/client/portability/download.js';
	import { intoView } from '$lib/components/into-view.js';
	import { Button } from '$lib/components/ui/button/index.js';
	import { Input } from '$lib/components/ui/input/index.js';
	import WordmarkLogo from '$lib/components/wordmark-logo.svelte';
	import * as m from '$lib/paraglide/messages.js';

	let database = $state<Dexie | null>(null);
	let confirmation = $state('');
	let pending = $state(false);
	let message = $state<string>(m.recovery_checking());
	let failed = $state(false);
	let resetError = $state<string | null>(null);
	const requiredConfirmation = $derived(database ? getRecoveryResetConfirmation(database) : '');
	/** The words around the text to type, which stands in its own type. */
	const [beforeConfirmation, afterConfirmation] = m
		.recovery_reset_explained({ text: '\n' })
		.split('\n');

	onMount(() => {
		void getBrowserRecoveryDatabase()
			.then((opened) => {
				database = opened;
				message = m.recovery_ready();
			})
			.catch(() => {
				failed = true;
				message = m.recovery_cannot_open();
			});
	});

	const recoveryMessage = ({
		archives,
		skipped,
		repaired,
		unreadable
	}: RecoveryArchiveExport): string => {
		const skippedCount = Object.values(skipped).reduce((total, count) => total + count, 0);
		const repairedCount = Object.values(repaired).reduce((total, count) => total + count, 0);
		return [
			archives.length === 1
				? m.recovery_saved()
				: m.recovery_saved_many({ count: archives.length }),
			skippedCount === 1
				? m.recovery_skipped_one()
				: skippedCount > 1
					? m.recovery_skipped_many({ count: skippedCount })
					: '',
			repairedCount === 1
				? m.recovery_repaired_one()
				: repairedCount > 1
					? m.recovery_repaired_many({ count: repairedCount })
					: '',
			unreadable.length > 0 ? m.recovery_unreadable_tables({ tables: unreadable.join(', ') }) : ''
		]
			.filter(Boolean)
			.join(' ');
	};

	const downloadRecovery = async () => {
		if (!database) return;
		pending = true;
		failed = false;
		try {
			const recovery = await exportRecoveryArchives(database);
			if (recovery.archives.length === 0) {
				failed = true;
				message = m.recovery_nothing();
				return;
			}
			for (const { displayName, blob } of recovery.archives) {
				downloadBlob(blob, portableArchiveFileName(`recovery ${displayName}`));
			}
			failed = recovery.unreadable.length > 0;
			message = recoveryMessage(recovery);
		} catch {
			failed = true;
			message = m.recovery_failed();
		} finally {
			pending = false;
		}
	};

	const resetDatabase = async () => {
		if (!database) return;
		pending = true;
		resetError = null;
		try {
			await resetRecoveredDatabase(database, confirmation);
			clearBrowserDatabasePromises();
			clearBrowserRecoveryRequired();
			window.location.assign('/plan');
		} catch {
			resetError = m.recovery_reset_failed();
			pending = false;
		}
	};

	const retryStartup = () => {
		clearBrowserRecoveryRequired();
		clearBrowserDatabasePromises();
		window.location.assign('/plan');
	};
</script>

<svelte:head><title>{m.recovery_title()} · Maal</title></svelte:head>

<main
	class="grid h-svh justify-items-center overflow-y-auto bg-background px-6 py-12 text-foreground"
>
	<div class="my-auto grid w-full max-w-lg gap-12">
		<header class="grid gap-4">
			<WordmarkLogo class="mb-4 h-9 w-auto justify-self-start text-brand" />
			<h1 class="text-3xl leading-tight tracking-tight text-balance">
				{m.recovery_heading()}
			</h1>
			<p class="text-base text-pretty text-muted-foreground">{m.recovery_explained()}</p>
			<Button variant="secondary" class="mt-1 justify-self-start" onclick={retryStartup}>
				{m.recovery_retry()}
			</Button>
		</header>

		<section class="grid gap-4">
			<h2 class="text-xl tracking-tight">{m.recovery_download_title()}</h2>
			<p class="text-base text-pretty text-muted-foreground">
				{m.recovery_download_explained({ menu: m.data_title() })}
			</p>
			<Button
				class="justify-self-start"
				disabled={!database || pending}
				onclick={() => void downloadRecovery()}
			>
				<DownloadIcon />
				{m.recovery_download()}
			</Button>
			<p
				role={failed ? 'alert' : 'status'}
				class={['text-base text-pretty', failed ? 'text-destructive' : 'text-muted-foreground']}
			>
				{message}
			</p>
		</section>

		<section class="grid gap-4">
			<h2 class="text-xl tracking-tight">{m.recovery_reset_title()}</h2>
			<p class="text-base text-pretty text-muted-foreground">
				{beforeConfirmation}<code class="font-mono text-sm font-semibold break-all text-foreground"
					>{requiredConfirmation || 'RESET …'}</code
				>{afterConfirmation}
			</p>
			<Input
				bind:value={confirmation}
				autocomplete="off"
				aria-label={m.recovery_reset_confirmation()}
			/>
			<Button
				variant="destructive"
				class="justify-self-start"
				disabled={!database || pending || confirmation !== requiredConfirmation}
				onclick={() => void resetDatabase()}
			>
				{m.recovery_reset()}
			</Button>
			{#if resetError}
				<p role="alert" class="text-base text-destructive" {@attach intoView}>{resetError}</p>
			{/if}
		</section>
	</div>
</main>
