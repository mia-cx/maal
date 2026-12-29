<script lang="ts">
	import * as m from '$lib/paraglide/messages';
	import { intoView } from '$lib/components/into-view.js';
	import type { MaalDatabase } from '$lib/client/local/database.js';
	import CopyField from '$lib/components/settings/copy-field.svelte';
	import McpCreatedKeyPanel from '$lib/components/settings/mcp-created-key-panel.svelte';
	import McpKeyForm from '$lib/components/settings/mcp-key-form.svelte';
	import McpKeyList from '$lib/components/settings/mcp-key-list.svelte';
	import McpOAuthClients from '$lib/components/settings/mcp-oauth-clients.svelte';
	import SettingsGroup from '$lib/components/settings-group.svelte';
	import type {
		McpKey,
		McpKeyPreset,
		McpScope,
		McpScopeGroupId,
		McpScopeLevels
	} from '$lib/settings/mcp-key-model';
	import type { SettingsHousehold } from '$lib/settings/types';

	let {
		database,
		profileId,
		locked,
		mcpServerUrl,
		mcpKeys,
		mcpKeysBusy,
		rerollingMcpKeyId,
		revokingMcpKeyId,
		createdMcpKey,
		mcpKeyFormOpen = $bindable(false),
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
		mcpMessage,
		mcpError,
		loadMcpKeys,
		rerollMcpAccessKey,
		confirmRevokeMcpKey,
		copyCreatedMcpKey,
		setMcpScopeRead,
		setMcpScopeWrite,
		setMcpPreset,
		toggleMcpHousehold,
		createMcpAccessKey
	}: {
		database: MaalDatabase;
		profileId: string;
		/** There is no plan. These settings show, and ask the server for nothing. */
		locked: boolean;
		mcpServerUrl: string;
		mcpKeys: McpKey[];
		mcpKeysBusy: boolean;
		rerollingMcpKeyId: string | null;
		revokingMcpKeyId: string | null;
		createdMcpKey: string | null;
		mcpKeyFormOpen: boolean;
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
		mcpMessage: string | null;
		mcpError: string | null;
		loadMcpKeys: (force?: boolean) => void | Promise<void>;
		rerollMcpAccessKey: (key: McpKey) => void | Promise<void>;
		confirmRevokeMcpKey: (key: McpKey) => void | Promise<void>;
		copyCreatedMcpKey: () => void | Promise<void>;
		setMcpScopeRead: (groupId: McpScopeGroupId, checked: boolean) => void;
		setMcpScopeWrite: (groupId: McpScopeGroupId, checked: boolean) => void;
		setMcpPreset: (preset: 'custom' | McpKeyPreset) => void;
		toggleMcpHousehold: (householdId: string, checked: boolean) => void;
		createMcpAccessKey: () => void | Promise<void>;
	} = $props();

	let oauthClientFormOpen = $state(false);
</script>

{#snippet problem()}
	{#if mcpError}
		<p class="text-sm text-destructive" role="alert" {@attach intoView}>{mcpError}</p>
	{/if}
{/snippet}

{#if mcpKeyFormOpen}
	<!-- In place of the list, so there is one thing to do. -->
	<SettingsGroup title={m.settings_create_mcp_key()}>
		<McpKeyForm
			bind:mcpKeyLabel
			bind:mcpKeyPreset
			bind:mcpKeyHouseholdKind
			bind:mcpHouseholdPickerOpen
			bind:mcpHouseholdQuery
			{mcpKeyCreating}
			{selectedMcpScopes}
			{mcpKeyHouseholdIds}
			{mcpScopeLevels}
			{mcpHouseholdPickerLabel}
			{filteredMcpHouseholds}
			{setMcpScopeRead}
			{setMcpScopeWrite}
			{setMcpPreset}
			{toggleMcpHousehold}
			cancel={() => (mcpKeyFormOpen = false)}
			{createMcpAccessKey}
		/>
		{@render problem()}
	</SettingsGroup>
{:else}
	{#if !oauthClientFormOpen}
		{#if createdMcpKey}
			<McpCreatedKeyPanel
				{createdMcpKey}
				message={mcpMessage}
				error={mcpError}
				{copyCreatedMcpKey}
			/>
		{/if}
		<SettingsGroup title={m.settings_mcp_server_address()}>
			<p class="max-w-prose text-pretty text-muted-foreground">{m.settings_mcp_address_hint()}</p>
			<CopyField label={m.settings_mcp_server_address()} labelHidden value={mcpServerUrl} />
		</SettingsGroup>
		<SettingsGroup title={m.settings_connected_agents()}>
			<McpKeyList
				{mcpKeys}
				{mcpKeysBusy}
				failed={mcpError !== null}
				{rerollingMcpKeyId}
				{revokingMcpKeyId}
				{loadMcpKeys}
				{rerollMcpAccessKey}
				{confirmRevokeMcpKey}
				openCreateForm={() => (mcpKeyFormOpen = true)}
			/>
			{#if !createdMcpKey}
				{#if mcpMessage}
					<p class="text-sm text-muted-foreground" role="status">{mcpMessage}</p>
				{/if}
				{@render problem()}
			{/if}
		</SettingsGroup>
	{/if}
	{#key profileId}
		<McpOAuthClients
			{database}
			{profileId}
			{locked}
			bind:formOpen={oauthClientFormOpen}
			onconnectionsended={() => loadMcpKeys(true)}
		/>
	{/key}
{/if}
