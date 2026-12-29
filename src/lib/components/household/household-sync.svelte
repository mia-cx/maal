<script lang="ts">
	import { online } from 'svelte/reactivity/window';

	import type { HouseholdPlan } from '$lib/client/household-plan.js';
	import type { SyncStatus } from '$lib/client/sync/status.js';
	import LockedSetting from '$lib/components/billing/locked-setting.svelte';
	import OnlyOnDevice from '$lib/components/billing/only-on-device.svelte';
	import { needsPlan, planHref, planStatus } from '$lib/components/billing/plan-context.js';
	import SettingsFacts from '$lib/components/settings-facts.svelte';
	import SettingsGroup from '$lib/components/settings-group.svelte';
	import { Button } from '$lib/components/ui/button/index.js';
	import * as m from '$lib/paraglide/messages.js';
	import { getLocale } from '$lib/paraglide/runtime.js';

	/** Whether this household's data is on the person's other devices too, and the plan that does it. */
	let {
		householdName,
		plan,
		sync,
		signInHref
	}: {
		householdName: string;
		plan: HouseholdPlan;
		sync: SyncStatus;
		/** Where to sign in again, for someone whose session ended. Nothing syncs until then. */
		signInHref: string | null;
	} = $props();

	const locked = $derived(needsPlan(plan));
	const syncTime = new Intl.DateTimeFormat(getLocale(), {
		dateStyle: 'medium',
		timeStyle: 'short'
	});
	const waiting = $derived(
		sync.waiting === 1 ? m.sync_change_waiting() : m.sync_changes_waiting({ count: sync.waiting })
	);
	const status = $derived.by(() => {
		if (locked) return m.sync_off();
		if (signInHref) return m.sync_signed_out();
		if (online.current === false) {
			return sync.waiting > 0 ? `${m.sync_offline()} · ${waiting}` : m.sync_offline();
		}
		if (sync.waiting > 0) return waiting;
		return sync.lastSyncedAt && sync.firstUploadDone
			? m.sync_all_synced()
			: m.sync_not_all_synced();
	});
</script>

{#snippet onlyOnDevice()}
	<OnlyOnDevice {householdName} {signInHref} />
{/snippet}

<SettingsGroup id="sync" title={m.sync_cloud_sync()}>
	<LockedSetting
		label={m.sync_cloud_sync()}
		{locked}
		{plan}
		from="sync"
		instead={plan.localOnly ? onlyOnDevice : undefined}
	>
		<SettingsFacts
			facts={[
				{ label: m.sync_status(), value: status },
				{
					label: m.sync_last_synced(),
					value: locked || !sync.lastSyncedAt ? '' : syncTime.format(new Date(sync.lastSyncedAt))
				},
				{ label: m.billing_plan(), value: planStatus(plan) }
			]}
		/>
		{#if plan.canManage || plan.localOnly || signInHref}
			<div class="flex flex-wrap gap-2">
				{#if signInHref && !locked}
					<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- the address is on the Worker -->
					<Button href={signInHref}>{m.app_sign_in()}</Button>
				{/if}
				{#if plan.canManage || plan.localOnly}
					<Button variant="secondary" href={planHref('sync')}>{m.billing_manage_plan()}</Button>
				{/if}
			</div>
		{/if}
	</LockedSetting>
</SettingsGroup>
