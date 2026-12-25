<script lang="ts">
	import * as m from '$lib/paraglide/messages';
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

	// An agent that signed in has one of the two levels its connect page offered.
	const accessLabel = $derived(
		keyRecord.signedIn && keyRecord.preset !== 'full_access'
			? m.connect_read_only()
			: presetLabel(keyRecord.preset)
	);
</script>

<li class="flex items-center justify-between gap-3 px-3 py-2">
	<div class="min-w-0">
		<p class="truncate text-xs font-medium">{keyRecord.label}</p>
		<p class="truncate text-xs text-muted-foreground">
			{accessLabel} · {keyRecord.householdScope.kind === 'all'
				? 'All households'
				: keyRecord.householdScope.householdIds.length === 1
					? '1 household'
					: `${keyRecord.householdScope.householdIds.length} households`}
			{#if keyRecord.revokedAt}
				{m.settings_revoked()}{/if}
		</p>
		<p class="truncate text-xs text-muted-foreground">
			{keyRecord.signedIn ? m.settings_agent_signed_in() : m.settings_agent_uses_key()} · {keyRecord.lastUsedAt
				? m.settings_last_used({ date: new Date(keyRecord.lastUsedAt).toLocaleDateString() })
				: m.settings_not_used_yet()}
		</p>
	</div>
	{#if keyRecord.signedIn}
		<Button
			variant="outline"
			size="sm"
			disabled={revokingMcpKeyId === keyRecord.id}
			aria-label={m.settings_disconnect_agent({ label: keyRecord.label })}
			onclick={() => confirmRevokeMcpKey(keyRecord)}
		>
			{m.settings_disconnect()}
		</Button>
	{:else}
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
					disabled={Boolean(keyRecord.revokedAt) ||
						rerollingMcpKeyId === keyRecord.id ||
						revokingMcpKeyId === keyRecord.id}
					aria-label={`Open actions for ${keyRecord.label}`}
				>
					<EllipsisIcon class="size-4" />
				</Button>
			{/snippet}
		</DropdownMenu.Trigger>
		<DropdownMenu.Content align="end">
			<DropdownMenu.Item onclick={() => rerollMcpAccessKey(keyRecord)}>
				{rerollingMcpKeyId === keyRecord.id ? 'Rerolling…' : 'Reroll key'}
			</DropdownMenu.Item>
			<DropdownMenu.Separator />
			<DropdownMenu.Item variant="destructive" onclick={() => confirmRevokeMcpKey(keyRecord)}>
				{revokingMcpKeyId === keyRecord.id ? 'Revoking…' : 'Revoke key'}
			</DropdownMenu.Item>
		</DropdownMenu.Content>
	</DropdownMenu.Root>
{/snippet}
