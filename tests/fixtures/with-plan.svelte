<script lang="ts">
	import type { Component } from 'svelte';

	import type { HouseholdPlan } from '$lib/client/household-plan.js';
	import { provideActivePlan } from '$lib/components/billing/plan-context.js';

	/** Renders one component as the app does: with the open household's plan already known. */
	let {
		plan,
		of: Shown,
		given
	}: {
		plan: HouseholdPlan | null;
		// eslint-disable-next-line @typescript-eslint/no-explicit-any -- any component with its own props
		of: Component<any>;
		/** The component's own props. */
		given: Record<string, unknown>;
	} = $props();

	provideActivePlan(() => plan);
</script>

<Shown {...given} />
