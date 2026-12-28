<script lang="ts">
	import type { HouseholdPlan } from '$lib/client/household-plan.js';
	import { Button, type ButtonVariant } from '$lib/components/ui/button/index.js';

	import { planHref, planLinkLabel, whoCanStart } from './plan-context.js';

	/** Stands where something needs a plan: one sentence about it, and the way to get one. */
	let {
		text,
		plan,
		variant = 'secondary'
	}: {
		/** What the plan does here. */
		text: string;
		plan: HouseholdPlan | null;
		variant?: ButtonVariant;
	} = $props();

	const asksSomeoneElse = $derived(plan !== null && !plan.localOnly && !plan.canManage);
</script>

<div class="grid justify-items-start gap-3">
	<p class="max-w-prose text-base text-pretty">{text}</p>
	{#if plan && asksSomeoneElse}
		<p class="max-w-prose text-pretty text-muted-foreground">{whoCanStart(plan)}</p>
	{:else}
		<Button {variant} href={planHref()}>{planLinkLabel(plan)}</Button>
	{/if}
</div>
