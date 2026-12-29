<script lang="ts">
	import * as m from '$lib/paraglide/messages';
	import LockedSetting from '$lib/components/billing/locked-setting.svelte';
	import { needsPlan, useActivePlan } from '$lib/components/billing/plan-context.js';
	import { intoView } from '$lib/components/into-view.js';
	import { Button } from '$lib/components/ui/button';
	import { Input } from '$lib/components/ui/input';

	/**
	 * The web page a recipe comes from, which anyone can note. Importing fills the rest of the sheet from
	 * it, and only that needs a plan.
	 */
	let {
		sourceUrl = $bindable(''),
		canImport,
		ready,
		busy,
		error,
		onimport,
		onleave
	}: {
		sourceUrl: string;
		canImport: boolean;
		/** The text is a link that can be imported. */
		ready: boolean;
		busy: boolean;
		error: string | null;
		onimport: () => void;
		/** Keeps the recipe while someone looks at the plans. See `LockedSetting`. */
		onleave?: () => Promise<boolean>;
	} = $props();

	const errorId = $props.id();
	const activePlan = useActivePlan();
	const plan = $derived(activePlan());
</script>

<div class="grid gap-1.5">
	<label class="grid gap-1.5 text-sm font-semibold">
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
		<!-- A row of its own, so the words about the plan have room without standing on the field. -->
		<div class="mt-0.5">
			<LockedSetting
				label={m.menu_import()}
				locked={needsPlan(plan)}
				{plan}
				from="recipe"
				small
				{onleave}
			>
				<!-- Someone who can't manage the household reads who can, which takes more room. -->
				<div class={[plan && !plan.canManage && !plan.localOnly && 'min-h-15']}>
					<Button variant="secondary" disabled={!ready || busy} onclick={onimport}>
						{busy ? m.menu_importing() : m.menu_import()}
					</Button>
				</div>
			</LockedSetting>
		</div>
	{/if}
	{#if error}
		<p id={errorId} role="alert" class="text-sm text-destructive" {@attach intoView}>{error}</p>
	{/if}
</div>
