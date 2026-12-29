<script lang="ts">
	import * as m from '$lib/paraglide/messages';
	import LockedSetting from '$lib/components/billing/locked-setting.svelte';
	import { needsPlan, useActivePlan } from '$lib/components/billing/plan-context.js';
	import { intoView } from '$lib/components/into-view.js';
	import { Button } from '$lib/components/ui/button';
	import { Input } from '$lib/components/ui/input';

	/** The web page a recipe comes from. Importing fills the rest of the sheet from it. */
	let {
		sourceUrl = $bindable(''),
		saved,
		canImport,
		ready,
		busy,
		error,
		onimport
	}: {
		sourceUrl: string;
		/** The recipe is in the menu already, so the link is part of it, and stays readable. */
		saved: boolean;
		canImport: boolean;
		/** The text is a link that can be imported. */
		ready: boolean;
		busy: boolean;
		error: string | null;
		onimport: () => void;
	} = $props();

	const errorId = $props.id();
	const activePlan = useActivePlan();
	const importNeedsPlan = $derived(canImport && needsPlan(activePlan()));
</script>

<LockedSetting
	label={m.menu_import()}
	locked={importNeedsPlan && !saved}
	plan={activePlan()}
	from="recipe"
	small
>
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
			{#if canImport && !(importNeedsPlan && saved)}
				<Button variant="secondary" disabled={!ready || busy} onclick={onimport}>
					{busy ? m.menu_importing() : m.menu_import()}
				</Button>
			{/if}
		</div>
		{#if error}
			<p id={errorId} role="alert" class="text-sm text-destructive" {@attach intoView}>{error}</p>
		{/if}
	</div>
</LockedSetting>
