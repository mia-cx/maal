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

	let database = $state<Dexie | null>(null);
	let confirmation = $state('');
	let pending = $state(false);
	let message = $state('Checking which local records can be read…');
	let failed = $state(false);
	let resetError = $state<string | null>(null);
	const requiredConfirmation = $derived(database ? getRecoveryResetConfirmation(database) : '');

	onMount(() => {
		void getBrowserRecoveryDatabase()
			.then((opened) => {
				database = opened;
				message = 'Your local data is ready for a read-only recovery export.';
			})
			.catch(() => {
				failed = true;
				message =
					'Your browser can’t open the data on this device, so there is nothing to download yet. Close every other Maal tab, or restart your browser, and try again.';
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
				? 'Recovery archive saved.'
				: `${archives.length} recovery archives saved, one per person.`,
			skippedCount === 1
				? '1 unreadable record was skipped.'
				: skippedCount > 1
					? `${skippedCount} unreadable records were skipped.`
					: '',
			repairedCount === 1
				? '1 record was repaired to keep the archive restorable.'
				: repairedCount > 1
					? `${repairedCount} records were repaired to keep the archive restorable.`
					: '',
			unreadable.length > 0 ? `These tables could not be read: ${unreadable.join(', ')}.` : ''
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
				message = 'No readable profile data was found, so there is nothing to download.';
				return;
			}
			for (const { displayName, blob } of recovery.archives) {
				downloadBlob(blob, portableArchiveFileName(`recovery ${displayName}`));
			}
			failed = recovery.unreadable.length > 0;
			message = recoveryMessage(recovery);
		} catch {
			failed = true;
			message = 'The archive could not be made. Try again.';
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
			resetError = 'The data was not deleted. Close every other Maal tab and try again.';
			pending = false;
		}
	};

	const retryStartup = () => {
		clearBrowserRecoveryRequired();
		clearBrowserDatabasePromises();
		window.location.assign('/plan');
	};
</script>

<svelte:head><title>Local data recovery · Maal</title></svelte:head>

<main
	class="grid h-svh justify-items-center overflow-y-auto bg-background px-6 py-12 text-foreground"
>
	<div class="my-auto grid w-full max-w-lg gap-12">
		<header class="grid gap-4">
			<WordmarkLogo class="mb-4 h-9 w-auto justify-self-start text-brand" />
			<h1 class="text-3xl leading-tight tracking-tight text-balance">
				Save your readable data first
			</h1>
			<p class="text-base text-pretty text-muted-foreground">
				Maal couldn’t start with the data on this device. Nothing syncs or changes while you are
				here.
			</p>
			<Button variant="secondary" class="mt-1 justify-self-start" onclick={retryStartup}>
				Try normal startup again
			</Button>
		</header>

		<section class="grid gap-4">
			<h2 class="text-xl tracking-tight">Download readable data</h2>
			<p class="text-base text-pretty text-muted-foreground">
				The archive holds your recipes, meals and check-ins, and isn’t encrypted. After a reset,
				import it with Import or export data in the profile menu.
			</p>
			<Button
				class="justify-self-start"
				disabled={!database || pending}
				onclick={() => void downloadRecovery()}
			>
				<DownloadIcon /> Download recovery archive
			</Button>
			<p
				role={failed ? 'alert' : 'status'}
				class={['text-base text-pretty', failed ? 'text-destructive' : 'text-muted-foreground']}
			>
				{message}
			</p>
		</section>

		<section class="grid gap-4">
			<h2 class="text-xl tracking-tight">Reset local data</h2>
			<p class="text-base text-pretty text-muted-foreground">
				This permanently deletes this browser’s Maal database. Type
				<code class="font-mono text-sm font-semibold break-all text-foreground"
					>{requiredConfirmation || 'RESET …'}</code
				> to continue.
			</p>
			<Input bind:value={confirmation} autocomplete="off" aria-label="Reset confirmation" />
			<Button
				variant="destructive"
				class="justify-self-start"
				disabled={!database || pending || confirmation !== requiredConfirmation}
				onclick={() => void resetDatabase()}
			>
				Reset local database
			</Button>
			{#if resetError}
				<p role="alert" class="text-base text-destructive" {@attach intoView}>{resetError}</p>
			{/if}
		</section>
	</div>
</main>
