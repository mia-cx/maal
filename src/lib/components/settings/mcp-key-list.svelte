<script lang="ts">
	import * as m from '$lib/paraglide/messages';
	import { Button } from '$lib/components/ui/button';
	import McpKeyListItem from '$lib/components/settings/mcp-key-list-item.svelte';
	import type { McpKey } from '$lib/settings/mcp-key-model';

	let {
		mcpKeys,
		mcpKeysBusy,
		rerollingMcpKeyId,
		revokingMcpKeyId,
		loadMcpKeys,
		rerollMcpAccessKey,
		confirmRevokeMcpKey,
		openCreateForm
	}: {
		mcpKeys: McpKey[];
		mcpKeysBusy: boolean;
		rerollingMcpKeyId: string | null;
		revokingMcpKeyId: string | null;
		loadMcpKeys: (force?: boolean) => void | Promise<void>;
		rerollMcpAccessKey: (key: McpKey) => void | Promise<void>;
		confirmRevokeMcpKey: (key: McpKey) => void | Promise<void>;
		openCreateForm: () => void;
	} = $props();
</script>

{#if mcpKeysBusy && mcpKeys.length === 0}
	<p class="text-muted-foreground">{m.settings_loading_mcp_keys()}</p>
{:else if mcpKeys.length === 0}
	<p class="text-muted-foreground">{m.settings_no_connected_agents()}</p>
{:else}
	<ul class="grid gap-4">
		{#each mcpKeys as key (key.id)}
			<McpKeyListItem
				keyRecord={key}
				{rerollingMcpKeyId}
				{revokingMcpKeyId}
				{rerollMcpAccessKey}
				{confirmRevokeMcpKey}
			/>
		{/each}
	</ul>
{/if}
<div class="flex flex-wrap gap-2">
	<Button variant="secondary" onclick={openCreateForm}>{m.settings_create_mcp_key()}</Button>
	<Button variant="ghost" disabled={mcpKeysBusy} onclick={() => loadMcpKeys(true)}>
		{m.settings_refresh()}
	</Button>
</div>
