<script lang="ts">
	import { liveQuery } from 'dexie';
	import { onMount, type Component } from 'svelte';
	import CheckIcon from '@lucide/svelte/icons/check';
	import ChevronsUpDownIcon from '@lucide/svelte/icons/chevrons-up-down';
	import KeyRoundIcon from '@lucide/svelte/icons/key-round';
	import LockKeyholeIcon from '@lucide/svelte/icons/lock-keyhole';
	import LogOutIcon from '@lucide/svelte/icons/log-out';
	import PackageOpenIcon from '@lucide/svelte/icons/package-open';
	import PlusIcon from '@lucide/svelte/icons/plus';
	import RefreshCwIcon from '@lucide/svelte/icons/refresh-cw';
	import Settings2Icon from '@lucide/svelte/icons/settings-2';
	import Trash2Icon from '@lucide/svelte/icons/trash-2';

	import { createAuthSlotId, MAX_AUTHENTICATED_SLOTS } from '$lib/auth-slots/contracts.js';
	import { retainedAuthSlots } from '$lib/client/auth-slot-projection.js';
	import type { MaalDatabase } from '$lib/client/local/database.js';
	import {
		clearProfilePin,
		lockProfile,
		setProfilePin,
		switchActiveProfile
	} from '$lib/client/local/profiles.js';
	import {
		removeLocalProfileFromDevice,
		signOutLocalProfile
	} from '$lib/client/profile-sessions.js';
	import type { AuthSlotRecord } from '$lib/client/local/records.js';
	import type { Profile } from '$lib/domain/household/contracts.js';
	import DeleteConfirmDialog from '$lib/components/delete-confirm-dialog.svelte';
	import { intoView } from '$lib/components/into-view.js';
	import ProfileAvatar from '$lib/components/profile-avatar.svelte';
	import ProfileUnlockForm from '$lib/components/profile-unlock-form.svelte';
	import { pinChangeErrorMessage } from '$lib/components/settings/pin-errors.js';
	import TestProfile from '$lib/components/test-profile.svelte';
	import { Button } from '$lib/components/ui/button/index.js';
	import * as Dialog from '$lib/components/ui/dialog/index.js';
	import * as DropdownMenu from '$lib/components/ui/dropdown-menu/index.js';
	import { Input } from '$lib/components/ui/input/index.js';
	import * as m from '$lib/paraglide/messages.js';
	import * as Sidebar from '$lib/components/ui/sidebar/index.js';
	import { useSidebar } from '$lib/components/ui/sidebar/index.js';

	type ProfileView = { profile: Profile; slot: AuthSlotRecord | null; locked: boolean };

	let {
		database,
		onexport
	}: {
		database: MaalDatabase;
		onexport?: (profileId: string) => void | Promise<void>;
	} = $props();

	const sidebar = useSidebar();
	let views = $state<ProfileView[]>([]);
	let activeProfileId = $state<string | null>(null);
	let unlockProfile = $state<ProfileView | null>(null);
	let manageProfile = $state<ProfileView | null>(null);
	let removeProfile = $state<ProfileView | null>(null);
	let unlockOpen = $state(false);
	let manageOpen = $state(false);
	let removeOpen = $state(false);
	let portableOpen = $state(false);
	let portableProfileId = $state<string | null>(null);
	let currentPin = $state('');
	let newPin = $state('');
	let message = $state('');
	let menuOpen = $state(false);
	/** What went wrong in the menu, and at which of its items. */
	let menuError = $state<{ at: string; text: string } | null>(null);
	let pending = $state(false);
	let addSlotId = $state(createAuthSlotId());

	const activeView = $derived(
		views.find(({ profile }) => profile.profileId === activeProfileId) ?? views[0] ?? null
	);
	/** The open profile. Unlike `activeView` it never stands in for one that isn't open. */
	const activeProfile = $derived(
		views.find(({ profile }) => profile.profileId === activeProfileId) ?? null
	);
	const retainedSlotCount = $derived(retainedAuthSlots(views).length);
	const addProfileHref = $derived(
		`/api/auth-slots/${addSlotId}/authorize?purpose=add-profile&returnTo=${encodeURIComponent('/plan')}`
	);
	const reauthHref = (view: ProfileView): string | null =>
		view.slot
			? `/api/auth-slots/${view.slot.authSlotId}/authorize?purpose=reauthenticate&returnTo=${encodeURIComponent('/plan')}`
			: null;

	onMount(() => {
		const subscription = liveQuery(async () => {
			const [profiles, slots, active, locks] = await Promise.all([
				database.profiles.orderBy('lastUsedAt').reverse().toArray(),
				database.authSlots.toArray(),
				database.uiState.get('activeProfileId'),
				database.uiState.filter(({ key }) => key.startsWith('profileLock:')).toArray()
			]);
			const slotsByProfile = new Map(slots.map((slot) => [slot.profileId, slot]));
			const lockedIds = new Set(
				locks
					.filter(({ value }) => value === true)
					.map(({ key }) => key.slice('profileLock:'.length))
			);
			return {
				activeProfileId: typeof active?.value === 'string' ? active.value : null,
				views: profiles.map((profile) => ({
					profile,
					slot: slotsByProfile.get(profile.profileId) ?? null,
					locked: lockedIds.has(profile.profileId)
				}))
			};
		}).subscribe(({ activeProfileId: nextActive, views: nextViews }) => {
			activeProfileId = nextActive;
			views = nextViews;
		});
		return () => subscription.unsubscribe();
	});

	/** The menu stays open until this worked, so a failure shows at the item someone just pressed. */
	const runInMenu = async (at: string, action: () => Promise<unknown>, failure: string) => {
		if (pending) return;
		pending = true;
		menuError = null;
		try {
			await action();
			menuOpen = false;
		} catch {
			menuError = { at, text: failure };
		} finally {
			pending = false;
		}
	};

	const chooseProfile = async (view: ProfileView) => {
		if (view.locked) {
			menuOpen = false;
			unlockProfile = view;
			unlockOpen = true;
			return;
		}
		await runInMenu(
			view.profile.profileId,
			() => switchActiveProfile(database, view.profile.profileId),
			m.app_profile_could_not_open()
		);
	};

	const changePin = async (change: (profileId: string) => Promise<void>) => {
		if (!manageProfile) return;
		pending = true;
		message = '';
		try {
			await change(manageProfile.profile.profileId);
			currentPin = '';
			newPin = '';
			manageOpen = false;
		} catch (cause) {
			message = pinChangeErrorMessage(cause);
		} finally {
			pending = false;
		}
	};
	const savePin = () =>
		changePin((profileId) => setProfilePin(database, profileId, newPin, currentPin));
	const removePin = () =>
		changePin((profileId) => clearProfilePin(database, profileId, currentPin));

	const signOut = (view: ProfileView) =>
		runInMenu(
			'sign-out',
			() => signOutLocalProfile(database, view.profile.profileId),
			m.profile_sign_out_needs_connection()
		);

	const confirmRemoval = async () => {
		if (!removeProfile) return;
		pending = true;
		message = '';
		try {
			await removeLocalProfileFromDevice(database, removeProfile.profile.profileId);
			removeOpen = false;
		} catch {
			message = m.profile_not_removed();
		} finally {
			pending = false;
		}
	};

	// It brings the code for archives, so it loads when someone opens the menu that leads to it.
	const loadPortableData = () => import('$lib/components/portable-data-dialog.svelte');
	let PortableDataDialog = $state.raw<
		Awaited<ReturnType<typeof loadPortableData>>['default'] | null
	>(null);
	const openPortableData = async (profileId: string) => {
		if (onexport) {
			await onexport(profileId);
			return;
		}
		PortableDataDialog ??= (await loadPortableData()).default;
		portableProfileId = profileId;
		portableOpen = true;
	};
	const menuChanged = (opened: boolean) => {
		menuError = null;
		if (opened) void loadPortableData();
	};
</script>

{#snippet linkItem(href: string, Icon: Component, label: string)}
	<DropdownMenu.Item>
		{#snippet child({ props })}
			<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -->
			<a {...props} {href}><Icon /> {label}</a>
		{/snippet}
	</DropdownMenu.Item>
{/snippet}

<!-- Goes inside the item, because a menu may only hold items. -->
{#snippet problemAt(item: string)}
	{#if menuError?.at === item}
		<span role="alert" class="text-sm text-destructive" {@attach intoView}>{menuError.text}</span>
	{/if}
{/snippet}

{#if PortableDataDialog}
	<PortableDataDialog
		{database}
		profileId={portableProfileId ?? activeProfileId}
		bind:open={portableOpen}
	/>
{/if}

<Dialog.Root bind:open={unlockOpen}>
	<Dialog.Content class="sm:max-w-sm">
		<Dialog.Header>
			<Dialog.Title
				>{m.profile_open({ name: unlockProfile?.profile.displayName ?? '' })}</Dialog.Title
			>
			<Dialog.Description>{m.profile_enter_pin()}</Dialog.Description>
		</Dialog.Header>
		{#if unlockProfile}
			<ProfileUnlockForm
				{database}
				profile={unlockProfile.profile}
				slot={unlockProfile.slot}
				onopen={() => (unlockOpen = false)}
			/>
			<Button
				variant="ghost"
				class="-ml-3 justify-self-start text-destructive"
				onclick={() => {
					message = '';
					removeProfile = unlockProfile;
					unlockOpen = false;
					removeOpen = true;
				}}
			>
				<Trash2Icon />
				{m.profile_remove_from_device()}
			</Button>
		{/if}
	</Dialog.Content>
</Dialog.Root>

<Dialog.Root bind:open={manageOpen}>
	<Dialog.Content class="sm:max-w-sm">
		<Dialog.Header>
			<Dialog.Title>{m.profile_pin()}</Dialog.Title>
			<Dialog.Description>{m.settings_pin_explained()}</Dialog.Description>
		</Dialog.Header>
		<form
			class="grid gap-3"
			onsubmit={(event) => {
				event.preventDefault();
				void savePin();
			}}
		>
			{#if manageProfile?.profile.lockPolicy === 'pin'}
				<Input
					type="password"
					inputmode="numeric"
					pattern="[0-9][0-9][0-9][0-9][0-9]?[0-9]?[0-9]?[0-9]?"
					maxlength={8}
					placeholder={m.settings_current_pin()}
					bind:value={currentPin}
					autocomplete="current-password"
					aria-label={m.settings_current_pin()}
				/>
			{/if}
			<Input
				type="password"
				inputmode="numeric"
				pattern="[0-9][0-9][0-9][0-9][0-9]?[0-9]?[0-9]?[0-9]?"
				maxlength={8}
				placeholder={m.settings_pin_rule()}
				bind:value={newPin}
				autocomplete="new-password"
				aria-label={m.settings_new_pin()}
			/>
			{#if message}
				<p class="text-sm text-destructive" role="alert" {@attach intoView}>{message}</p>
			{/if}
			<Dialog.Footer>
				{#if manageProfile?.profile.lockPolicy === 'pin'}
					<Button
						type="button"
						variant="secondary"
						disabled={pending}
						onclick={() => void removePin()}>{m.settings_remove_pin()}</Button
					>
				{/if}
				<Button type="submit" disabled={pending || newPin.length < 4}>{m.profile_save_pin()}</Button
				>
			</Dialog.Footer>
		</form>
	</Dialog.Content>
</Dialog.Root>

<DeleteConfirmDialog
	bind:open={removeOpen}
	title={m.profile_remove_title({ name: removeProfile?.profile.displayName ?? '' })}
	description={m.profile_remove_description()}
	confirmLabel={m.profile_remove()}
	busy={pending}
	error={message || null}
	onconfirm={confirmRemoval}
>
	{#snippet extra()}
		{#if !removeProfile?.locked}
			<Button
				variant="secondary"
				class="sm:mr-auto"
				onclick={() => removeProfile && void openPortableData(removeProfile.profile.profileId)}
			>
				{m.data_export_first()}
			</Button>
		{/if}
	{/snippet}
</DeleteConfirmDialog>

<Sidebar.Menu>
	<Sidebar.MenuItem>
		<DropdownMenu.Root bind:open={menuOpen} onOpenChange={menuChanged}>
			<DropdownMenu.Trigger>
				{#snippet child({ props })}
					<Sidebar.MenuButton
						class="h-auto min-h-11 gap-2.5 rounded-control p-1 pe-3 group-data-[collapsible=icon]:size-9! group-data-[collapsible=icon]:p-0! data-[state=open]:bg-sidebar-accent data-[state=open]:text-sidebar-accent-foreground"
						{...props}
						data-profile-menu
						aria-label={sidebar.state === 'collapsed'
							? (activeView?.profile.displayName ?? m.settings_add_profile())
							: undefined}
					>
						{#if activeView}
							<ProfileAvatar
								name={activeView.profile.displayName}
								src={activeView.profile.profilePictureUrl}
								class="size-[min(2.25rem,12vw)]"
							/>
							<div class="grid min-w-0 flex-1 text-start text-sm leading-tight">
								<span class="truncate font-medium">{activeView.profile.displayName}</span>
								<span class="truncate text-xs"
									>{activeView.profile.email ?? m.profile_offline()}</span
								>
							</div>
						{:else}
							<span class="grid size-9 shrink-0 place-items-center rounded-full bg-field"
								><PlusIcon class="size-4" /></span
							>
							<span>{m.settings_add_profile()}</span>
						{/if}
						<ChevronsUpDownIcon class="ms-auto size-4" />
					</Sidebar.MenuButton>
				{/snippet}
			</DropdownMenu.Trigger>
			<DropdownMenu.Content
				class="w-(--bits-dropdown-menu-anchor-width) min-w-[min(18rem,calc(100vw-1rem))]"
				side={sidebar.isMobile ? 'top' : 'right'}
				align="end"
				sideOffset={8}
			>
				{#each views as view (view.profile.profileId)}
					{@const active = view.profile.profileId === activeProfileId}
					<DropdownMenu.Item
						class="min-h-13 pl-2 data-disabled:opacity-100"
						disabled={active}
						closeOnSelect={false}
						onclick={() => void chooseProfile(view)}
					>
						<ProfileAvatar
							name={view.profile.displayName}
							src={view.profile.profilePictureUrl}
							class="size-[min(2.25rem,12vw)]"
						/>
						<div class="grid min-w-0 flex-1 leading-tight">
							<span class="font-medium">{view.profile.displayName}</span>
							<span class="text-sm text-muted-foreground">
								{view.profile.authState === 'reauthRequired' || view.profile.authState === 'stale'
									? m.settings_session_ended()
									: (view.profile.email ?? m.profile_offline())}
							</span>
							{@render problemAt(view.profile.profileId)}
						</div>
						{#if active}
							<CheckIcon />
						{:else if view.locked}
							<LockKeyholeIcon class="text-muted-foreground" />
						{/if}
					</DropdownMenu.Item>
				{/each}
				{#if retainedSlotCount < MAX_AUTHENTICATED_SLOTS}
					{@render linkItem(addProfileHref, PlusIcon, m.settings_add_profile())}
				{:else}
					<p class="px-4 py-2 text-sm text-pretty text-muted-foreground">
						{m.profile_limit()}
					</p>
				{/if}
				<TestProfile {database} as="menu" />
				<DropdownMenu.Separator />
				{@render linkItem('/settings/account', Settings2Icon, m.settings_settings())}
				{#if activeProfile}
					{@const view = activeProfile}
					<DropdownMenu.Item onclick={() => void openPortableData(view.profile.profileId)}>
						<PackageOpenIcon />
						{m.data_title()}
					</DropdownMenu.Item>
					<DropdownMenu.Item
						onclick={() => {
							manageProfile = view;
							currentPin = '';
							newPin = '';
							message = '';
							manageOpen = true;
						}}
					>
						<KeyRoundIcon />
						{view.profile.lockPolicy === 'pin' ? m.settings_change_pin() : m.settings_set_pin()}
					</DropdownMenu.Item>
					{#if view.profile.lockPolicy === 'pin'}
						<DropdownMenu.Item
							closeOnSelect={false}
							onclick={() =>
								void runInMenu(
									'lock',
									() => lockProfile(database, view.profile.profileId),
									m.notice_change_not_saved()
								)}
						>
							<LockKeyholeIcon />
							<span class="grid min-w-0 leading-tight">
								<span>{m.profile_lock()}</span>
								{@render problemAt('lock')}
							</span>
						</DropdownMenu.Item>
					{/if}
					{#if (view.profile.authState === 'reauthRequired' || view.profile.authState === 'stale') && reauthHref(view)}
						{@render linkItem(reauthHref(view)!, RefreshCwIcon, m.settings_sign_in_again())}
					{/if}
					{#if view.profile.authState !== 'signedOut'}
						<DropdownMenu.Item closeOnSelect={false} onclick={() => void signOut(view)}>
							<LogOutIcon />
							<span class="grid min-w-0 leading-tight">
								<span>{m.profile_sign_out()}</span>
								{@render problemAt('sign-out')}
							</span>
						</DropdownMenu.Item>
					{/if}
					<DropdownMenu.Item
						variant="destructive"
						onclick={() => {
							message = '';
							removeProfile = view;
							removeOpen = true;
						}}
					>
						<Trash2Icon />
						{m.profile_remove_from_device()}
					</DropdownMenu.Item>
				{/if}
			</DropdownMenu.Content>
		</DropdownMenu.Root>
	</Sidebar.MenuItem>
</Sidebar.Menu>
