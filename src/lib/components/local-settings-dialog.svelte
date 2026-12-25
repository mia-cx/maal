<script lang="ts">
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import { liveQuery } from 'dexie';
	import { onMount } from 'svelte';

	import { createAuthSlotId } from '$lib/auth-slots/contracts.js';
	import {
		createMcpKey,
		listCachedMcpKeys,
		listMcpKeys,
		rerollMcpKey,
		revokeMcpKey
	} from '$lib/client/mcp-keys.js';
	import type { MaalDatabase } from '$lib/client/local/database.js';
	import { readPlanGrants } from '$lib/client/plan-grants.js';
	import {
		activeHouseholdKey,
		clearProfilePin,
		lockProfile,
		setProfilePin,
		switchActiveProfile
	} from '$lib/client/local/profiles.js';
	import type { AuthSlotRecord } from '$lib/client/local/records.js';
	import AccountDeletionSection from '$lib/components/settings/account-deletion-section.svelte';
	import AccountSettingsSection from '$lib/components/settings/account-settings-section.svelte';
	import BillingSettingsSection from '$lib/components/settings/billing-settings-section.svelte';
	import LanguageSetting from '$lib/components/settings/language-setting.svelte';
	import { mcpKeyErrorMessage, mcpKeyLabelError } from '$lib/components/settings/mcp-key-errors.js';
	import McpSettingsSection from '$lib/components/settings/mcp-settings-section.svelte';
	import { pinChangeErrorMessage } from '$lib/components/settings/pin-errors.js';
	import SecuritySettingsSection from '$lib/components/settings/security-settings-section.svelte';
	import SettingsCategoryNav from '$lib/components/settings/settings-category-nav.svelte';
	import DeleteConfirmDialog from '$lib/components/delete-confirm-dialog.svelte';
	import EmptyPlace from '$lib/components/empty-place.svelte';
	import SignInPlace from '$lib/components/sign-in-place.svelte';
	import { Button } from '$lib/components/ui/button/index.js';
	import * as Dialog from '$lib/components/ui/dialog/index.js';
	import type { BillingCapability } from '$lib/domain/billing/contracts.js';
	import * as m from '$lib/paraglide/messages';
	import type { Household, Membership, Profile } from '$lib/domain/household/contracts.js';
	import {
		filterMcpHouseholds,
		mcpHouseholdPickerLabel as formatMcpHouseholdPickerLabel,
		scopeLevelsForScopes,
		scopesForPreset,
		selectedMcpHouseholds as selectMcpHouseholds,
		selectedMcpScopesForLevels,
		setMcpScopeReadLevel,
		setMcpScopeWriteLevel,
		toggleMcpHouseholdId,
		type McpKey,
		type McpKeyPreset,
		type McpScopeGroupId,
		type McpScopeLevels
	} from '$lib/settings/mcp-key-model.js';
	import {
		settingsCategories,
		settingsCategoryFromParam,
		type SettingsCategory
	} from '$lib/settings/categories.js';
	import type { SettingsCategoryId, SettingsHousehold } from '$lib/settings/types.js';

	type SettingsView = {
		profiles: readonly Profile[];
		activeProfile: Profile | null;
		activeSlot: AuthSlotRecord | null;
		activeHousehold: Household | null;
		activeMembership: Membership | null;
		mcpHouseholds: SettingsHousehold[];
		mcpPaidAccess: boolean;
		transferCandidates: readonly { workosUserId: string; name: string }[];
	};

	let { database }: { database: MaalDatabase } = $props();

	let open = $state(false);
	let activeCategory = $state<SettingsCategoryId>('account');
	let view = $state<SettingsView>({
		profiles: [],
		activeProfile: null,
		activeSlot: null,
		activeHousehold: null,
		activeMembership: null,
		mcpHouseholds: [],
		mcpPaidAccess: false,
		transferCandidates: []
	});
	let viewLoaded = $state(false);
	let categoryNav = $state<HTMLElement | null>(null);
	let navigationError = $state<string | null>(null);
	let lastSettingsUrlParam = $state<string | null>(null);
	let categoryNavigationRequestId = 0;

	let switchingProfileId = $state<string | null>(null);
	let profileError = $state<string | null>(null);
	let pin = $state('');
	let currentPin = $state('');
	let securityBusy = $state(false);
	let securityMessage = $state<string | null>(null);
	let securityError = $state<string | null>(null);

	let mcpKeys = $state<McpKey[]>([]);
	let mcpOwnerUserId = $state<string | null>(null);
	let mcpKeysLoaded = $state(false);
	let mcpKeysBusy = $state(false);
	let mcpKeyCreating = $state(false);
	let mcpKeyFormOpen = $state(false);
	let mcpKeyLabel = $state('');
	let mcpKeyPreset = $state<'custom' | McpKeyPreset>('read_only_planner');
	let mcpScopeLevels = $state<McpScopeLevels>(
		scopeLevelsForScopes(scopesForPreset('read_only_planner'))
	);
	let mcpKeyHouseholdKind = $state<'all' | 'households'>('households');
	let mcpKeyHouseholdIds = $state<string[]>([]);
	let mcpHouseholdPickerOpen = $state(false);
	let mcpHouseholdQuery = $state('');
	let createdMcpKey = $state<string | null>(null);
	let mcpMessage = $state<string | null>(null);
	let mcpError = $state<string | null>(null);
	let mcpKeyToRevoke = $state<McpKey | null>(null);
	let mcpRevokeOpen = $state(false);
	let revokingMcpKeyId = $state<string | null>(null);
	let rerollingMcpKeyId = $state<string | null>(null);

	const categories: SettingsCategory[] = settingsCategories;
	const activeCategoryDetails = $derived(
		categories.find((category) => category.id === activeCategory) ?? categories[0]
	);
	const selectedMcpScopes = $derived(selectedMcpScopesForLevels(mcpScopeLevels));
	const selectedMcpHouseholds = $derived(
		selectMcpHouseholds(view.mcpHouseholds, mcpKeyHouseholdIds)
	);
	const mcpHouseholdPickerLabel = $derived(formatMcpHouseholdPickerLabel(selectedMcpHouseholds));
	const filteredMcpHouseholds = $derived(
		filterMcpHouseholds(view.mcpHouseholds, mcpHouseholdQuery)
	);
	const mcpServerUrl = $derived(`${page.url.origin}/mcp`);
	const reauthHref = $derived(
		view.activeSlot && view.activeProfile?.authState !== 'authenticated'
			? `/api/auth-slots/${view.activeSlot.authSlotId}/authorize?purpose=reauthenticate&returnTo=${encodeURIComponent(page.url.pathname + page.url.search)}`
			: null
	);
	const addProfileHref = $derived(
		`/api/auth-slots/${createAuthSlotId()}/authorize?purpose=add-profile&returnTo=${encodeURIComponent('/plan?settings=account')}`
	);

	const readView = async (): Promise<SettingsView> => {
		const active = await database.uiState.get('activeProfileId');
		const activeProfileId = typeof active?.value === 'string' ? active.value : null;
		const [profiles, activeProfile] = await Promise.all([
			database.profiles.orderBy('lastUsedAt').reverse().toArray(),
			activeProfileId ? database.profiles.get(activeProfileId) : undefined
		]);
		if (!activeProfile) {
			return {
				profiles,
				activeProfile: null,
				activeSlot: null,
				activeHousehold: null,
				activeMembership: null,
				mcpHouseholds: [],
				mcpPaidAccess: false,
				transferCandidates: []
			};
		}
		const activeHouseholdState = await database.uiState.get(
			activeHouseholdKey(activeProfile.profileId)
		);
		const activeHouseholdId =
			typeof activeHouseholdState?.value === 'string' ? activeHouseholdState.value : null;
		const [activeSlot, memberships, households, capabilities] = await Promise.all([
			database.authSlots.where('profileId').equals(activeProfile.profileId).first(),
			database.memberships.where('workosUserId').equals(activeProfile.workosUserId).toArray(),
			database.households.toArray(),
			database.billingCapabilities.toArray()
		]);
		const householdById = new Map(
			households.map((household) => [household.householdId, household])
		);
		const activeHousehold = activeHouseholdId
			? (householdById.get(activeHouseholdId) ?? null)
			: null;
		const activeMembership =
			memberships.find(
				(membership) =>
					membership.householdId === activeHouseholdId && membership.status === 'active'
			) ?? null;
		const activeMemberships = memberships.filter(({ status }) => status === 'active');
		const accessibleIds = new Set(activeMemberships.map(({ householdId }) => householdId));
		const mcpHouseholds = households
			.filter(
				(household) =>
					accessibleIds.has(household.householdId) &&
					!household.localOnly &&
					household.deletionState === 'active'
			)
			.map((household) => ({ id: household.householdId, name: household.name }));
		const capabilityByHousehold = new Map(
			capabilities.map((capability) => [capability.householdId, capability] as const)
		);
		const grants = await readPlanGrants(database, activeProfile.workosUserId);
		const mcpPaidAccess = mcpHouseholds.some(({ id }) => {
			const capability: BillingCapability | undefined = capabilityByHousehold.get(id);
			return (
				capability?.state === 'enabled' || capability?.state === 'grace' || grants[id] !== undefined
			);
		});
		const activeHouseholdMemberships = activeHouseholdId
			? await database.memberships.where('householdId').equals(activeHouseholdId).toArray()
			: [];
		const profileByUserId = new Map(profiles.map((profile) => [profile.workosUserId, profile]));
		return {
			profiles,
			activeProfile,
			activeSlot: activeSlot ?? null,
			activeHousehold,
			activeMembership,
			mcpHouseholds,
			mcpPaidAccess,
			transferCandidates: activeHouseholdMemberships
				.filter(
					(membership) =>
						membership.status === 'active' &&
						membership.roleSlug === 'admin' &&
						membership.workosUserId !== activeProfile.workosUserId
				)
				.map((membership) => ({
					workosUserId: membership.workosUserId,
					name: profileByUserId.get(membership.workosUserId)?.displayName ?? membership.workosUserId
				}))
		};
	};

	onMount(() => {
		const subscription = liveQuery(readView).subscribe((next) => {
			const nextOwner = next.activeProfile?.workosUserId ?? null;
			if (nextOwner !== mcpOwnerUserId) {
				mcpOwnerUserId = nextOwner;
				mcpKeys = [];
				mcpKeysLoaded = false;
				createdMcpKey = null;
				void (next.activeProfile
					? listCachedMcpKeys(database, next.activeProfile.profileId).then((keys) => {
							if (mcpOwnerUserId === nextOwner) mcpKeys = keys;
						})
					: Promise.resolve());
			}
			view = next;
			viewLoaded = true;
			if (mcpKeyHouseholdIds.length === 0 && next.mcpHouseholds[0]) {
				mcpKeyHouseholdIds = [next.mcpHouseholds[0].id];
			}
		});
		return () => subscription.unsubscribe();
	});

	const chooseCategory = async (category: SettingsCategory) => {
		if (category.disabled) return;
		const requestId = ++categoryNavigationRequestId;
		const previousCategory = activeCategory;
		activeCategory = category.id;
		navigationError = null;
		const nextUrl = new URL(page.url);
		nextUrl.searchParams.set('settings', category.id);
		try {
			// eslint-disable-next-line svelte/no-navigation-without-resolve -- the route path is resolved before its query string is appended
			await goto(`${resolve('/plan')}${nextUrl.search}${nextUrl.hash}`, {
				keepFocus: true,
				noScroll: true,
				replaceState: true
			});
			if (requestId === categoryNavigationRequestId) lastSettingsUrlParam = category.id;
		} catch {
			if (requestId !== categoryNavigationRequestId) return;
			activeCategory = previousCategory;
			navigationError = 'Could not update the settings URL.';
		}
	};

	$effect(() => {
		const raw = page.url.searchParams.get('settings');
		if (!raw && lastSettingsUrlParam) {
			// A link in the settings, or the back button, went to another screen.
			lastSettingsUrlParam = null;
			open = false;
			return;
		}
		const category = settingsCategoryFromParam(raw);
		if (!category || raw === lastSettingsUrlParam) return;
		activeCategory = category;
		open = true;
		lastSettingsUrlParam = raw;
	});

	// However the settings close, a new key and the words about it go. That includes a key that only
	// arrives after they closed: nobody would expect it on the screen later.
	$effect(() => {
		if (open || !createdMcpKey) return;
		createdMcpKey = null;
		mcpMessage = null;
	});

	$effect(() => {
		if (open || !lastSettingsUrlParam) return;
		const nextUrl = new URL(page.url);
		nextUrl.searchParams.delete('settings');
		lastSettingsUrlParam = null;
		// eslint-disable-next-line svelte/no-navigation-without-resolve -- the route path is resolved before its query string is appended
		void goto(`${resolve('/plan')}${nextUrl.search}${nextUrl.hash}`, {
			keepFocus: true,
			noScroll: true,
			replaceState: true
		});
	});

	const switchProfile = async (profile: Profile) => {
		switchingProfileId = profile.profileId;
		profileError = null;
		try {
			await switchActiveProfile(database, profile.profileId);
		} catch {
			profileError =
				profile.lockPolicy === 'pin'
					? 'Open this locked profile from the sidebar and enter its PIN.'
					: m.app_profile_could_not_open();
		} finally {
			switchingProfileId = null;
		}
	};

	const changePin = async (change: (profileId: string) => Promise<void>, done: string) => {
		if (!view.activeProfile) return;
		securityBusy = true;
		securityMessage = null;
		securityError = null;
		try {
			await change(view.activeProfile.profileId);
			pin = '';
			currentPin = '';
			securityMessage = done;
		} catch (cause) {
			securityError = pinChangeErrorMessage(cause);
		} finally {
			securityBusy = false;
		}
	};
	const savePin = () =>
		changePin(
			(profileId) => setProfilePin(database, profileId, pin, currentPin),
			'Profile PIN saved.'
		);
	const removePin = () =>
		changePin(
			(profileId) => clearProfilePin(database, profileId, currentPin),
			'Profile PIN removed.'
		);

	const lockActiveProfile = async () => {
		if (!view.activeProfile) return;
		securityMessage = null;
		securityError = null;
		try {
			await lockProfile(database, view.activeProfile.profileId);
			open = false;
		} catch (cause) {
			securityError = pinChangeErrorMessage(cause);
		}
	};

	const loadMcpKeys = async (force = false) => {
		if (!view.activeProfile || !view.mcpPaidAccess || mcpKeysBusy || (mcpKeysLoaded && !force))
			return;
		mcpKeysBusy = true;
		mcpError = null;
		try {
			mcpKeys = await listMcpKeys(database, view.activeProfile.profileId);
			mcpKeysLoaded = true;
		} catch (cause) {
			mcpError = mcpKeyErrorMessage(cause, m.settings_mcp_keys_could_not_load);
			// Stop the effect's retry loop so this error stays visible; Refresh retries explicitly.
			mcpKeysLoaded = true;
		} finally {
			mcpKeysBusy = false;
		}
	};

	$effect(() => {
		if (open && activeCategory === 'mcp' && view.mcpPaidAccess) void loadMcpKeys();
	});

	const setMcpPreset = (preset: 'custom' | McpKeyPreset) => {
		mcpKeyPreset = preset;
		if (preset !== 'custom') mcpScopeLevels = scopeLevelsForScopes(scopesForPreset(preset));
	};

	const setMcpScopeRead = (groupId: McpScopeGroupId, checked: boolean) => {
		mcpKeyPreset = 'custom';
		mcpScopeLevels = setMcpScopeReadLevel(mcpScopeLevels, groupId, checked);
	};

	const setMcpScopeWrite = (groupId: McpScopeGroupId, checked: boolean) => {
		mcpKeyPreset = 'custom';
		mcpScopeLevels = setMcpScopeWriteLevel(mcpScopeLevels, groupId, checked);
	};

	const toggleMcpHousehold = (householdId: string, checked: boolean) => {
		mcpKeyHouseholdIds = toggleMcpHouseholdId(mcpKeyHouseholdIds, householdId, checked);
	};

	const createMcpAccessKey = async () => {
		if (!view.activeProfile) return;
		mcpMessage = null;
		mcpError = mcpKeyLabelError(mcpKeyLabel);
		if (mcpError) return;
		mcpKeyCreating = true;
		createdMcpKey = null;
		try {
			const created = await createMcpKey(database, view.activeProfile.profileId, {
				label: mcpKeyLabel.trim(),
				...(mcpKeyPreset === 'custom' ? {} : { preset: mcpKeyPreset }),
				scopes: selectedMcpScopes,
				householdScope:
					mcpKeyHouseholdKind === 'all'
						? { kind: 'all' }
						: { kind: 'households', householdIds: mcpKeyHouseholdIds }
			});
			createdMcpKey = created.key;
			mcpKeys = [created.record, ...mcpKeys];
			mcpKeyLabel = '';
			mcpKeyFormOpen = false;
			mcpMessage = 'MCP key created. Copy it now. It will not be shown again.';
		} catch (cause) {
			mcpError = mcpKeyErrorMessage(cause, m.settings_mcp_key_could_not_create);
		} finally {
			mcpKeyCreating = false;
		}
	};

	const rerollMcpAccessKey = async (key: McpKey) => {
		if (!view.activeProfile) return;
		rerollingMcpKeyId = key.id;
		mcpError = null;
		mcpMessage = null;
		createdMcpKey = null;
		try {
			const rerolled = await rerollMcpKey(database, view.activeProfile.profileId, key.id);
			createdMcpKey = rerolled.key;
			mcpKeys = [
				rerolled.record,
				...mcpKeys.map((candidate) =>
					candidate.id === key.id
						? { ...candidate, revokedAt: rerolled.record.createdAt }
						: candidate
				)
			];
			mcpMessage = 'MCP key rerolled. Copy the new key now. It will not be shown again.';
		} catch (cause) {
			mcpError = mcpKeyErrorMessage(cause, m.settings_mcp_key_could_not_reroll);
		} finally {
			rerollingMcpKeyId = null;
		}
	};

	const copyCreatedMcpKey = async () => {
		if (!createdMcpKey) return;
		mcpError = null;
		try {
			await navigator.clipboard.writeText(createdMcpKey);
			mcpMessage = 'Copied MCP key.';
		} catch {
			mcpMessage = null;
			mcpError = 'Could not copy the MCP key. Select and copy it manually.';
		}
	};

	const confirmRevokeMcpKey = (key: McpKey) => {
		mcpKeyToRevoke = key;
		mcpRevokeOpen = true;
	};

	const revokeMcpAccessKey = async () => {
		if (!view.activeProfile || !mcpKeyToRevoke) return;
		const { id: keyId, label, signedIn } = mcpKeyToRevoke;
		revokingMcpKeyId = keyId;
		mcpError = null;
		try {
			await revokeMcpKey(database, view.activeProfile.profileId, keyId);
			mcpKeys = signedIn
				? mcpKeys.filter((key) => key.id !== keyId)
				: mcpKeys.map((key) =>
						key.id === keyId ? { ...key, revokedAt: new Date().toISOString() } : key
					);
			mcpRevokeOpen = false;
			mcpKeyToRevoke = null;
			mcpMessage = signedIn ? m.settings_agent_disconnected({ label }) : 'MCP key revoked.';
		} catch (cause) {
			mcpError = mcpKeyErrorMessage(
				cause,
				signedIn ? m.settings_agent_could_not_disconnect : m.settings_mcp_key_could_not_revoke
			);
		} finally {
			revokingMcpKeyId = null;
		}
	};
</script>

<Dialog.Root bind:open>
	<!-- One size for every category, so nothing jumps between them. A phone gives it the whole screen. -->
	<Dialog.Content
		class="flex h-dvh max-h-none max-w-none flex-col gap-0 overflow-hidden rounded-none p-0 sm:max-w-none md:h-[min(42rem,calc(100svh-3rem))] md:w-[calc(100%-3rem)] md:max-w-4xl md:flex-row md:rounded-surface"
		onOpenAutoFocus={(event) => {
			event.preventDefault();
			categoryNav?.querySelector<HTMLElement>('[aria-current]')?.focus();
		}}
		onCloseAutoFocus={(event) => {
			// The menu item that opened the settings is gone. Its menu, or the way to it, is still there.
			event.preventDefault();
			const menu = document.querySelector<HTMLElement>('[data-profile-menu]');
			(menu ?? document.querySelector<HTMLElement>('[data-sidebar="trigger"]'))?.focus();
		}}
	>
		<div bind:this={categoryNav} class="shrink-0 md:w-60 md:overflow-y-auto">
			<!-- As tall as the close button's place, so the two line up. -->
			<Dialog.Title class="flex h-19 items-center px-5 text-2xl md:px-7">
				{m.settings_settings()}
			</Dialog.Title>
			<SettingsCategoryNav
				{activeCategory}
				{categories}
				onchoose={(category) => void chooseCategory(category)}
			/>
		</div>
		<section class="flex min-h-0 min-w-0 flex-1 flex-col">
			<!-- On a phone the pill above already says it. -->
			<h2 class="flex h-19 shrink-0 items-center px-6 pr-16 text-2xl tracking-tight max-md:sr-only">
				{activeCategoryDetails.label()}
			</h2>
			<div
				class="grid min-h-0 flex-1 grid-cols-1 content-start gap-12 overflow-y-auto px-5 pt-5 pb-10 md:px-6 md:pt-2"
			>
				{#if navigationError}
					<p class="text-sm text-destructive" role="alert">{navigationError}</p>
				{/if}

				{#if !viewLoaded}
					<!-- Reading this device takes a moment. Nothing is said about it. -->
				{:else if !view.activeProfile && activeCategory !== 'account'}
					<SignInPlace title={m.settings_sign_in_first()} {database} class="self-center" />
				{:else if activeCategory === 'account'}
					{#if view.profiles.length === 0}
						<SignInPlace title={m.settings_sign_in_first()} {database} />
					{:else}
						<AccountSettingsSection
							profiles={view.profiles}
							activeProfileId={view.activeProfile?.profileId ?? null}
							busyProfileId={switchingProfileId}
							error={profileError}
							{addProfileHref}
							onswitch={switchProfile}
						/>
					{/if}
					<LanguageSetting />
					{#if view.activeProfile && view.activeSlot}
						<AccountDeletionSection
							{database}
							profile={view.activeProfile}
							slot={view.activeSlot}
							signInHref={reauthHref}
						/>
					{/if}
				{:else if activeCategory === 'security' && view.activeProfile}
					<SecuritySettingsSection
						profile={view.activeProfile}
						slot={view.activeSlot}
						bind:pin
						bind:currentPin
						busy={securityBusy}
						message={securityMessage}
						error={securityError}
						{reauthHref}
						onsavepin={savePin}
						onremovepin={removePin}
						onlock={lockActiveProfile}
					/>
				{:else if activeCategory === 'mcp'}
					{#if view.mcpPaidAccess}
						<McpSettingsSection
							{mcpServerUrl}
							{mcpKeys}
							{mcpKeysBusy}
							{rerollingMcpKeyId}
							{revokingMcpKeyId}
							{createdMcpKey}
							bind:mcpKeyFormOpen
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
							{mcpMessage}
							{mcpError}
							{loadMcpKeys}
							{rerollMcpAccessKey}
							{confirmRevokeMcpKey}
							{copyCreatedMcpKey}
							{setMcpScopeRead}
							{setMcpScopeWrite}
							{setMcpPreset}
							{toggleMcpHousehold}
							{createMcpAccessKey}
						/>
					{:else}
						<div class="grid justify-items-start gap-5">
							<p class="max-w-prose text-base text-pretty">{m.settings_mcp_needs_a_plan()}</p>
							<Button href={resolve('/subscribe')}>{m.billing_see_plans()}</Button>
						</div>
					{/if}
				{:else if activeCategory === 'billing'}
					{#if view.activeProfile && view.activeHousehold}
						<BillingSettingsSection
							{database}
							profileId={view.activeProfile.profileId}
							householdId={view.activeHousehold.householdId}
							householdName={view.activeHousehold.name}
							workosUserId={view.activeProfile.workosUserId}
							localOnly={view.activeHousehold.localOnly}
							transferCandidates={view.transferCandidates}
						/>
					{:else}
						<EmptyPlace title={m.settings_billing_needs_household()} class="self-center">
							<Button href={`${resolve('/household')}?create=1`}>{m.app_create_household()}</Button>
						</EmptyPlace>
					{/if}
				{/if}
			</div>
		</section>
	</Dialog.Content>
</Dialog.Root>

<DeleteConfirmDialog
	bind:open={mcpRevokeOpen}
	{...mcpKeyToRevoke?.signedIn
		? {
				title: m.settings_disconnect_agent_title({ label: mcpKeyToRevoke.label }),
				description: m.settings_disconnect_agent_description({ label: mcpKeyToRevoke.label }),
				confirmLabel: m.settings_disconnect(),
				confirmingLabel: m.settings_disconnecting(),
				cancelLabel: m.settings_keep_connected()
			}
		: {
				title: 'Revoke MCP key?',
				description: mcpKeyToRevoke
					? `Clients using “${mcpKeyToRevoke.label}” will lose access immediately.`
					: 'Clients using this MCP key will lose access immediately.',
				confirmLabel: 'Revoke key',
				confirmingLabel: 'Revoking…',
				cancelLabel: 'Keep key'
			}}
	busy={Boolean(revokingMcpKeyId)}
	error={mcpError}
	onconfirm={revokeMcpAccessKey}
/>
