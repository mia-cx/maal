<script lang="ts">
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
	let {
		database,
		profile,
		pays
	}: {
		database: MaalDatabase;
		profile: Profile;
		/** This device knows of a plan they pay for. Without one nothing is asked: free use stays local. */
		pays: boolean;
	} = $props();

	let plans = $state.raw<PlansOutOfReach['plans']>([]);
	let asked = false;

	// Once, so the confirmation of a withdrawal stays when the plan is gone.
	$effect(() => {
		if (!pays || asked) return;
		asked = true;
		// Offline or signed out there is nothing to withdraw with. The settings ask again when they open.
		void readPlansOutOfReach(database, profile.profileId).then(
			(answer) => (plans = answer),
			() => undefined
		);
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
