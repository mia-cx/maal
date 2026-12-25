<script lang="ts">
	import * as m from '$lib/paraglide/messages';
	import { Checkbox } from '$lib/components/ui/checkbox';
	import {
		mcpScopeGroups,
		type McpScopeGroupId,
		type McpScopeLevels
	} from '$lib/settings/mcp-key-model';

	let {
		mcpScopeLevels,
		setMcpScopeRead,
		setMcpScopeWrite
	}: {
		mcpScopeLevels: McpScopeLevels;
		setMcpScopeRead: (groupId: McpScopeGroupId, checked: boolean) => void;
		setMcpScopeWrite: (groupId: McpScopeGroupId, checked: boolean) => void;
	} = $props();

	const id = $props.id();
</script>

<fieldset class="grid gap-1.5">
	<legend class="text-sm font-semibold">{m.settings_permissions()}</legend>
	{#each mcpScopeGroups as group (group.id)}
		{@const level = mcpScopeLevels[group.id] ?? 'none'}
		<div
			class="flex min-h-11 flex-wrap items-center gap-x-2"
			role="group"
			aria-labelledby={`${id}-${group.id}`}
		>
			<span id={`${id}-${group.id}`} class="min-w-0 flex-[1_1_6.5rem] text-base"
				>{group.label()}</span
			>
			{#if group.read}
				<label class="flex h-11 items-center gap-2.5 px-2">
					<Checkbox
						checked={level === 'read' || level === 'write'}
						disabled={level === 'write'}
						onCheckedChange={(checked) => setMcpScopeRead(group.id, checked === true)}
					/>
					{m.settings_read()}
				</label>
			{/if}
			{#if group.write}
				<label class="flex h-11 items-center gap-2.5 pl-2">
					<Checkbox
						checked={level === 'write'}
						onCheckedChange={(checked) => setMcpScopeWrite(group.id, checked === true)}
					/>
					{m.settings_write()}
				</label>
			{/if}
		</div>
	{/each}
</fieldset>
