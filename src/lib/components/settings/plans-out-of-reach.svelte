<script lang="ts">
	import { onMount } from 'svelte';

	import { readPlansOutOfReach } from '$lib/client/billing.js';
	import type { MaalDatabase } from '$lib/client/local/database.js';
	import PlanWithdrawal from '$lib/components/billing/plan-withdrawal.svelte';
	import type { PlansOutOfReach } from '$lib/domain/billing/contracts.js';
	import type { Profile } from '$lib/domain/household/contracts.js';

	/**
	 * Lets someone withdraw from a plan they pay for when nothing brings them to its page: they don't
	 * manage the household, they left it, or their account is being deleted. Nearly always there is
	 * none, and nothing shows.
	 */
	let { database, profile }: { database: MaalDatabase; profile: Profile } = $props();

	let plans = $state.raw<PlansOutOfReach['plans']>([]);

	onMount(async () => {
		// Offline or signed out there is nothing to withdraw with. The settings ask again when they open.
		plans = await readPlansOutOfReach(database, profile.profileId).catch(() => []);
	});
</script>

{#each plans as plan (plan.householdId)}
	<section class="grid gap-3" aria-label={plan.householdName}>
		<p class="text-base font-medium wrap-anywhere">{plan.householdName}</p>
		<PlanWithdrawal
			{database}
			profileId={profile.profileId}
			householdId={plan.householdId}
			householdName={plan.householdName}
			person={{ name: profile.displayName, email: profile.email }}
			capability={plan}
		/>
	</section>
{/each}
