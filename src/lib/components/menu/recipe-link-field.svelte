<script lang="ts">
	import * as m from '$lib/paraglide/messages';
	import { intoView } from '$lib/components/into-view.js';
	import { Button } from '$lib/components/ui/button';
	import { Input } from '$lib/components/ui/input';

	/** The web page a recipe comes from. Importing fills the rest of the sheet from it. */
	let {
		sourceUrl = $bindable(''),
		canImport,
		ready,
		busy,
		error,
		onimport
	}: {
		sourceUrl: string;
		canImport: boolean;
		/** The text is a link that can be imported. */
		ready: boolean;
		busy: boolean;
		error: string | null;
		onimport: () => void;
	} = $props();

	const errorId = $props.id();
</script>

<div class="grid gap-1.5">
	<div class="flex flex-wrap items-end gap-2">
		<label class="grid min-w-0 flex-[1_1_9rem] gap-1.5 text-sm font-semibold">
			{m.menu_link()}
			<Input
				bind:value={sourceUrl}
				inputmode="url"
				placeholder="https://"
				aria-describedby={error ? errorId : undefined}
				aria-invalid={error ? true : undefined}
			/>
		</label>
		{#if canImport}
			<Button variant="secondary" disabled={!ready || busy} onclick={onimport}>
				{busy ? m.menu_importing() : m.menu_import()}
			</Button>
		{/if}
	</div>
	{#if error}
		<p id={errorId} role="alert" class="text-sm text-destructive" {@attach intoView}>{error}</p>
	{/if}
</div>
