<script lang="ts">
	import type { Snippet } from 'svelte';

	import * as m from '$lib/paraglide/messages';
	import { errorText } from '$lib/readable-error';
	import { intoView } from '$lib/components/into-view.js';
	import { Button } from '$lib/components/ui/button';
	import * as Dialog from '$lib/components/ui/dialog';

	/**
	 * Asks once before something is deleted. The buttons name what happens. It opens on Cancel and
	 * ignores a held Enter, so the key that opened it never confirms it.
	 */
	let {
		open = $bindable(false),
		title,
		description,
		confirmLabel,
		confirmingLabel,
		cancelLabel = m.settings_cancel(),
		busy = false,
		error = null,
		status = null,
		onconfirm,
		details,
		extra
	}: {
		open?: boolean;
		title: string;
		description?: string;
		confirmLabel: string;
		confirmingLabel?: string;
		cancelLabel?: string;
		busy?: boolean;
		error?: string | null;
		/** How the `extra` action went. */
		status?: string | null;
		onconfirm: () => void | Promise<void>;
		/** What exactly is confirmed, under the description. */
		details?: Snippet;
		/** Another way out, such as exporting first. It stands before the other buttons. */
		extra?: Snippet;
	} = $props();

	let cancelButton = $state<HTMLButtonElement | null>(null);
	let localSubmitting = $state(false);
	let localError = $state<string | null>(null);
	const isBusy = $derived(busy || localSubmitting);
	const displayError = $derived(error ?? localError);

	$effect(() => {
		if (open) return;
		localError = null;
	});

	// Also after a failed try: the buttons were disabled then, and lost the focus.
	$effect(() => {
		if (!open || isBusy) return;
		const focusTimeout = window.setTimeout(() => cancelButton?.focus());
		return () => window.clearTimeout(focusTimeout);
	});

	const confirm = async () => {
		if (localSubmitting) return;
		localSubmitting = true;
		localError = null;
		try {
			await onconfirm();
		} catch (cause) {
			localError = errorText(cause, m.app_request_failed());
		} finally {
			localSubmitting = false;
		}
	};
</script>

<Dialog.Root bind:open>
	<Dialog.Content
		showCloseButton={false}
		class={extra ? 'sm:max-w-lg' : 'sm:max-w-[26rem]'}
		onOpenAutoFocus={(event) => {
			// Otherwise the first button gets it, and that is `extra`.
			event.preventDefault();
			cancelButton?.focus();
		}}
		onkeydown={(event) => {
			if (event.key === 'Enter' && event.repeat) event.preventDefault();
		}}
	>
		<Dialog.Header>
			<Dialog.Title class="pr-0">{title}</Dialog.Title>
			{#if description}<Dialog.Description>{description}</Dialog.Description>{/if}
		</Dialog.Header>
		{@render details?.()}

		{#if displayError}
			<p role="alert" class="text-sm text-destructive" {@attach intoView}>{displayError}</p>
		{/if}
		{#if status}<p role="status" class="text-sm">{status}</p>{/if}

		<Dialog.Footer>
			{@render extra?.()}
			<Button
				variant="ghost"
				disabled={isBusy}
				bind:ref={cancelButton}
				onclick={() => (open = false)}>{cancelLabel}</Button
			>
			<Button variant="destructive" disabled={isBusy} onclick={confirm}>
				{isBusy && confirmingLabel ? confirmingLabel : confirmLabel}
			</Button>
		</Dialog.Footer>
	</Dialog.Content>
</Dialog.Root>
