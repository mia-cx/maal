<script lang="ts">
	import { tick, untrack } from 'svelte';

	import {
		createMcpOAuthClient,
		deleteMcpOAuthClient,
		listMcpOAuthClients,
		type CreatedMcpOAuthClient,
		type McpOAuthClient
	} from '$lib/client/mcp-clients.js';
	import type { MaalDatabase } from '$lib/client/local/database.js';
	import DeleteConfirmDialog from '$lib/components/delete-confirm-dialog.svelte';
	import { intoView } from '$lib/components/into-view.js';
	import SettingsGroup from '$lib/components/settings-group.svelte';
	import CopyField from '$lib/components/settings/copy-field.svelte';
	import { mcpKeyErrorMessage } from '$lib/components/settings/mcp-key-errors.js';
	import { Button } from '$lib/components/ui/button';
	import { Checkbox } from '$lib/components/ui/checkbox';
	import { Input } from '$lib/components/ui/input';
	import { Textarea } from '$lib/components/ui/textarea';
	import * as m from '$lib/paraglide/messages';
	import { getLocale } from '$lib/paraglide/runtime';

	/**
	 * The OAuth clients this person created, for an agent that asks for a client ID and secret. The
	 * secret lives here only, so it is gone once these settings close.
	 */
	let {
		database,
		profileId,
		locked = false,
		formOpen = $bindable(false),
		onconnectionsended
	}: {
		database: MaalDatabase;
		profileId: string;
		/** There is no plan, so there is nothing to ask the server for yet. */
		locked?: boolean;
		/** The form takes the place of the other groups, so there is one thing to do. */
		formOpen: boolean;
		/** Deleting a client disconnects the agents that signed in with it. */
		onconnectionsended: () => void;
	} = $props();

	/** Where these agents send people back to, as in `docs/research/mcp-client-auth.md`. */
	const knownAgents = [
		{ name: 'Claude', address: 'https://claude.ai/api/mcp/auth_callback' },
		{ name: 'ChatGPT', address: 'https://chatgpt.com/connector_platform_oauth_redirect' }
	];
	const id = $props.id();
	const dateFormat = new Intl.DateTimeFormat(getLocale(), { dateStyle: 'medium' });

	let clients = $state.raw<readonly McpOAuthClient[]>([]);
	let loadError = $state<string | null>(null);

	let name = $state('');
	let chosenAddresses = $state<string[]>([]);
	let otherAddresses = $state('');
	let creating = $state(false);
	let createError = $state<string | null>(null);
	let created = $state.raw<CreatedMcpOAuthClient | null>(null);

	let clientToDelete = $state.raw<McpOAuthClient | null>(null);
	let deleteOpen = $state(false);
	let deleteError = $state<string | null>(null);

	let nameInput = $state<HTMLInputElement | null>(null);
	let createButton = $state<HTMLButtonElement | null>(null);
	let doneButton = $state<HTMLButtonElement | null>(null);

	const redirectUris = $derived([
		...chosenAddresses,
		...otherAddresses.split(/\s+/).filter((address) => address !== '')
	]);

	/** Joins two lists by ID, because the first list can arrive after someone created a client. */
	const joined = (first: readonly McpOAuthClient[], second: readonly McpOAuthClient[]) => [
		...new Map([...first, ...second].map((client) => [client.id, client])).values()
	];

	const load = async () => {
		try {
			const listed = await listMcpOAuthClients(database, profileId);
			clients = joined(clients, listed);
		} catch (cause) {
			loadError = mcpKeyErrorMessage(cause, m.settings_oauth_clients_could_not_load);
		}
	};
	$effect(() => {
		if (!locked) untrack(() => void load());
	});

	const chooseAddress = (address: string, chosen: boolean) => {
		chosenAddresses = chosen
			? [...chosenAddresses, address]
			: chosenAddresses.filter((candidate) => candidate !== address);
	};

	// The dialog takes the focus when the pressed button disappears, before `autofocus` would work.
	const openForm = async () => {
		formOpen = true;
		await tick();
		nameInput?.focus();
	};

	const closeForm = async () => {
		formOpen = false;
		created = null;
		createError = null;
		name = '';
		chosenAddresses = [];
		otherAddresses = '';
		await tick();
		createButton?.focus();
	};

	const create = async (event: SubmitEvent) => {
		event.preventDefault();
		if (creating) return;
		creating = true;
		createError = null;
		try {
			created = await createMcpOAuthClient(database, profileId, {
				name: name.trim(),
				redirectUris
			});
			clients = joined([created.client], clients);
			await tick();
			doneButton?.focus();
		} catch (cause) {
			createError = mcpKeyErrorMessage(cause, m.settings_oauth_client_could_not_create);
		} finally {
			creating = false;
		}
	};

	const deleteClient = async () => {
		if (!clientToDelete) return;
		const { id: clientId } = clientToDelete;
		deleteError = null;
		try {
			await deleteMcpOAuthClient(database, profileId, clientId);
		} catch (cause) {
			deleteError = mcpKeyErrorMessage(cause, m.settings_oauth_client_could_not_delete);
			return;
		}
		clients = clients.filter((client) => client.id !== clientId);
		deleteOpen = false;
		onconnectionsended();
		// After the closing dialog looked for the button that opened it, which is gone.
		window.setTimeout(() => createButton?.focus());
	};

	const websiteOf = (address: string): string => new URL(address).host || address;
</script>

{#if formOpen && created}
	<SettingsGroup title={created.client.name}>
		<CopyField label={m.settings_oauth_client_id()} value={created.client.id} />
		<CopyField label={m.settings_oauth_client_secret()} value={created.secret} />
		<p class="text-pretty" role="status">{m.settings_oauth_copy_secret_now()}</p>
		<Button class="justify-self-start" bind:ref={doneButton} onclick={closeForm}>
			{m.plan_done()}
		</Button>
	</SettingsGroup>
{:else if formOpen}
	<SettingsGroup title={m.settings_create_oauth_client()}>
		<form class="grid gap-6" onsubmit={create}>
			<label class="grid gap-1.5 text-sm font-semibold">
				{m.settings_name()}
				<Input bind:ref={nameInput} bind:value={name} maxlength={80} autocomplete="off" />
			</label>
			<fieldset class="grid gap-1.5">
				<legend class="text-sm font-semibold">{m.settings_oauth_return_addresses()}</legend>
				{#each knownAgents as agent (agent.address)}
					<label class="flex min-h-11 items-center gap-3 py-1">
						<Checkbox
							checked={chosenAddresses.includes(agent.address)}
							onCheckedChange={(checked) => chooseAddress(agent.address, checked)}
						/>
						<span class="min-w-0 leading-snug">
							{agent.name}
							<span class="block text-sm wrap-anywhere text-muted-foreground">{agent.address}</span>
						</span>
					</label>
				{/each}
			</fieldset>
			<label class="grid gap-1.5 text-sm font-semibold">
				{m.settings_oauth_other_addresses()}
				<Textarea
					bind:value={otherAddresses}
					class="field-sizing-fixed h-24"
					autocapitalize="off"
					autocomplete="off"
					spellcheck={false}
					aria-describedby={createError ? `${id}-error` : undefined}
				/>
			</label>
			<div class="flex flex-wrap gap-2">
				<Button type="submit" disabled={creating || !name.trim() || redirectUris.length === 0}>
					{m.settings_create_oauth_client()}
				</Button>
				<Button variant="ghost" disabled={creating} onclick={closeForm}>
					{m.settings_cancel()}
				</Button>
			</div>
		</form>
		{#if createError}
			<p id={`${id}-error`} class="text-sm text-destructive" role="alert" {@attach intoView}>
				{createError}
			</p>
		{/if}
	</SettingsGroup>
{:else}
	<SettingsGroup title={m.settings_oauth_clients()}>
		<p class="max-w-prose text-pretty text-muted-foreground">{m.settings_oauth_clients_hint()}</p>
		<!-- Before the list, so the button stays in place when the list arrives. -->
		<Button
			variant="secondary"
			class="justify-self-start"
			bind:ref={createButton}
			onclick={openForm}
		>
			{m.settings_create_oauth_client()}
		</Button>
		{#if loadError}
			<p class="text-sm text-destructive" role="alert">{loadError}</p>
		{/if}
		{#if clients.length > 0}
			<ul class="grid gap-4">
				{#each clients as client (client.id)}
					<li class="flex flex-wrap items-center justify-end gap-3">
						<div
							class="min-w-0 flex-[1_1_12rem] text-sm leading-snug wrap-anywhere text-muted-foreground"
						>
							<p id={`${id}-${client.id}`} class="text-[0.9375rem] font-medium text-foreground">
								{client.name}
							</p>
							<p>{client.id}</p>
							<p>
								{[...new Set(client.redirectUris.map(websiteOf))].join(', ')} · {client.lastUsedAt
									? m.settings_last_used({ date: dateFormat.format(new Date(client.lastUsedAt)) })
									: m.settings_not_used_yet()}
							</p>
						</div>
						<Button
							id={`${id}-delete-${client.id}`}
							variant="secondary"
							size="sm"
							aria-labelledby={`${id}-delete-${client.id} ${id}-${client.id}`}
							onclick={() => {
								clientToDelete = client;
								deleteError = null;
								deleteOpen = true;
							}}
						>
							{m.settings_delete_oauth_client()}
						</Button>
					</li>
				{/each}
			</ul>
		{/if}
	</SettingsGroup>
{/if}

<DeleteConfirmDialog
	bind:open={deleteOpen}
	title={m.settings_delete_oauth_client_title({ name: clientToDelete?.name ?? '' })}
	description={m.settings_delete_oauth_client_description()}
	confirmLabel={m.settings_delete_oauth_client()}
	error={deleteError}
	onconfirm={deleteClient}
/>
