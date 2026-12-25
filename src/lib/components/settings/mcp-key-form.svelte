<script lang="ts">
	import * as m from '$lib/paraglide/messages';
	import { Button } from '$lib/components/ui/button';
	import { Input } from '$lib/components/ui/input';
	import * as Select from '$lib/components/ui/select';
	import McpHouseholdAccessPicker from '$lib/components/settings/mcp-household-access-picker.svelte';
	import McpPermissionsEditor from '$lib/components/settings/mcp-permissions-editor.svelte';
	import {
		presetLabel,
		type McpKeyPreset,
		type McpScope,
		type McpScopeGroupId,
		type McpScopeLevels
	} from '$lib/settings/mcp-key-model';
	import type { SettingsHousehold } from '$lib/settings/types';

	let {
		mcpKeyLabel = $bindable(''),
		mcpKeyPreset = $bindable<'custom' | McpKeyPreset>('read_only_planner'),
		mcpKeyHouseholdKind = $bindable<'all' | 'households'>('households'),
		mcpHouseholdPickerOpen = $bindable(false),
		mcpHouseholdQuery = $bindable(''),
		mcpKeyCreating,
		selectedMcpScopes,
		mcpKeyHouseholdIds,
		mcpScopeLevels,
		mcpHouseholdPickerLabel,
		filteredMcpHouseholds,
		setMcpScopeRead,
		setMcpScopeWrite,
		setMcpPreset,
		toggleMcpHousehold,
		cancel,
		createMcpAccessKey
	}: {
		mcpKeyLabel: string;
		mcpKeyPreset: 'custom' | McpKeyPreset;
		mcpKeyHouseholdKind: 'all' | 'households';
		mcpHouseholdPickerOpen: boolean;
		mcpHouseholdQuery: string;
		mcpKeyCreating: boolean;
		selectedMcpScopes: McpScope[];
		mcpKeyHouseholdIds: string[];
		mcpScopeLevels: McpScopeLevels;
		mcpHouseholdPickerLabel: string;
		filteredMcpHouseholds: SettingsHousehold[];
		setMcpScopeRead: (groupId: McpScopeGroupId, checked: boolean) => void;
		setMcpScopeWrite: (groupId: McpScopeGroupId, checked: boolean) => void;
		setMcpPreset: (preset: 'custom' | McpKeyPreset) => void;
		toggleMcpHousehold: (householdId: string, checked: boolean) => void;
		cancel: () => void;
		createMcpAccessKey: () => void | Promise<void>;
	} = $props();
</script>

<div class="grid gap-6">
	<label class="grid gap-1.5 text-sm font-semibold">
		{m.settings_label()}
		<Input bind:value={mcpKeyLabel} placeholder={m.settings_claude_on_my_laptop()} autofocus />
	</label>
	<label class="grid gap-1.5 text-sm font-semibold">
		{m.connect_access()}
		<Select.Root
			type="single"
			value={mcpKeyPreset}
			onValueChange={(value) => setMcpPreset((value ?? 'custom') as 'custom' | McpKeyPreset)}
		>
			<Select.Trigger>
				{presetLabel(mcpKeyPreset === 'custom' ? undefined : mcpKeyPreset)}
			</Select.Trigger>
			<Select.Content aria-label={m.connect_access()}>
				{#each ['read_only_planner', 'meal_planner', 'full_access'] as const as preset (preset)}
					<Select.Item value={preset}>{presetLabel(preset)}</Select.Item>
				{/each}
				<Select.Item value="custom">{presetLabel()}</Select.Item>
			</Select.Content>
		</Select.Root>
	</label>
	<McpPermissionsEditor {mcpScopeLevels} {setMcpScopeRead} {setMcpScopeWrite} />
	<McpHouseholdAccessPicker
		bind:mcpKeyHouseholdKind
		bind:mcpHouseholdPickerOpen
		bind:mcpHouseholdQuery
		{mcpHouseholdPickerLabel}
		{filteredMcpHouseholds}
		{mcpKeyHouseholdIds}
		{toggleMcpHousehold}
	/>
	<div class="flex flex-wrap gap-2">
		<Button
			disabled={mcpKeyCreating ||
				!mcpKeyLabel.trim() ||
				!selectedMcpScopes.length ||
				(mcpKeyHouseholdKind === 'households' && !mcpKeyHouseholdIds.length)}
			onclick={createMcpAccessKey}
		>
			{mcpKeyCreating ? m.household_creating() : m.settings_create_mcp_key()}
		</Button>
		<Button variant="ghost" disabled={mcpKeyCreating} onclick={cancel}>
			{m.settings_cancel()}
		</Button>
	</div>
</div>
