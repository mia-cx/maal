<script lang="ts">
	import * as m from '$lib/paraglide/messages';
	import { useActivePlan } from '$lib/components/billing/plan-context.js';
	import PlanOffer from '$lib/components/billing/plan-offer.svelte';
	import { intoView } from '$lib/components/into-view.js';
	import { Button } from '$lib/components/ui/button';
	import { Input } from '$lib/components/ui/input';
	import * as Popover from '$lib/components/ui/popover';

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
	const activePlan = useActivePlan();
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
		{#if canImport && activePlan()?.coversMember === false}
			<!-- Opens at the button, so the recipe below stays where it is. -->
			<Popover.Root>
				<Popover.Trigger disabled={!ready}>
					{#snippet child({ props })}
						<Button {...props} variant="secondary" disabled={!ready}>{m.menu_import()}</Button>
					{/snippet}
				</Popover.Trigger>
				<Popover.Content align="end" aria-label={m.menu_import()}>
					<PlanOffer text={m.menu_url_import_requires_plan()} plan={activePlan()} />
				</Popover.Content>
			</Popover.Root>
		{:else if canImport}
			<Button variant="secondary" disabled={!ready || busy} onclick={onimport}>
				{busy ? m.menu_importing() : m.menu_import()}
			</Button>
		{/if}
	</div>
	{#if error}
		<p id={errorId} role="alert" class="text-sm text-destructive" {@attach intoView}>{error}</p>
	{/if}
</div>
