<script lang="ts">
	import * as m from '$lib/paraglide/messages';
	import { getLocale } from '$lib/paraglide/runtime';
	import { Button } from '$lib/components/ui/button';
	import * as DropdownMenu from '$lib/components/ui/dropdown-menu';
	import { presetLabel, type McpKey } from '$lib/settings/mcp-key-model';
	import EllipsisIcon from '@lucide/svelte/icons/ellipsis';

	let {
		keyRecord,
		rerollingMcpKeyId,
		revokingMcpKeyId,
		rerollMcpAccessKey,
		confirmRevokeMcpKey
	}: {
		keyRecord: McpKey;
		rerollingMcpKeyId: string | null;
		revokingMcpKeyId: string | null;
		rerollMcpAccessKey: (key: McpKey) => void | Promise<void>;
		confirmRevokeMcpKey: (key: McpKey) => void | Promise<void>;
	} = $props();

	const dateFormat = new Intl.DateTimeFormat(getLocale(), { dateStyle: 'medium' });
	// An agent that signed in has one of the two levels its connect page offered.
	const accessLabel = $derived(
		keyRecord.signedIn && keyRecord.preset !== 'full_access'
			? m.connect_read_only()
			: presetLabel(keyRecord.preset)
	);
</script>

<li class="flex flex-wrap items-center justify-end gap-3">
	<div class="min-w-0 flex-[1_1_12rem] text-sm leading-snug wrap-anywhere text-muted-foreground">
		<p class={['text-[0.9375rem] font-medium', !keyRecord.revokedAt && 'text-foreground']}>
			{keyRecord.label}
		</p>
		<p>
			{accessLabel} · {keyRecord.householdScope.kind === 'all'
				? m.settings_all_households()
				: keyRecord.householdScope.householdIds.length === 1
					? m.settings_one_household()
					: m.settings_household_count({
							count: keyRecord.householdScope.householdIds.length
						})}
		</p>
		<p>
			{keyRecord.signedIn ? m.settings_agent_signed_in() : m.settings_agent_uses_key()} · {keyRecord.revokedAt
				? m.household_revoked()
				: keyRecord.lastUsedAt
					? m.settings_last_used({ date: dateFormat.format(new Date(keyRecord.lastUsedAt)) })
					: m.settings_not_used_yet()}
		</p>
	</div>
	{#if keyRecord.signedIn}
		<Button
			variant="secondary"
			size="sm"
			disabled={revokingMcpKeyId === keyRecord.id}
			aria-label={m.settings_disconnect_agent({ label: keyRecord.label })}
			onclick={() => confirmRevokeMcpKey(keyRecord)}
		>
			{m.settings_disconnect()}
		</Button>
	{:else if !keyRecord.revokedAt}
		{@render keyActions()}
	{/if}
</li>

{#snippet keyActions()}
	<DropdownMenu.Root>
		<DropdownMenu.Trigger>
			{#snippet child({ props })}
				<Button
					{...props}
					type="button"
					variant="ghost"
					size="icon-sm"
					class="text-muted-foreground"
					disabled={rerollingMcpKeyId === keyRecord.id || revokingMcpKeyId === keyRecord.id}
					aria-label={m.app_actions_for({ name: keyRecord.label })}
				>
					<EllipsisIcon />
				</Button>
			{/snippet}
		</DropdownMenu.Trigger>
		<DropdownMenu.Content align="end">
			<DropdownMenu.Item onclick={() => rerollMcpAccessKey(keyRecord)}>
				{rerollingMcpKeyId === keyRecord.id ? m.settings_rerolling_key() : m.settings_reroll_key()}
			</DropdownMenu.Item>
			<DropdownMenu.Item variant="destructive" onclick={() => confirmRevokeMcpKey(keyRecord)}>
				{revokingMcpKeyId === keyRecord.id ? m.settings_revoking_key() : m.settings_revoke_key()}
			</DropdownMenu.Item>
		</DropdownMenu.Content>
	</DropdownMenu.Root>
{/snippet}
