<script lang="ts" module>
	import type { Membership } from '$lib/domain/household/contracts.js';

	export type MemberView = Membership & { name: string; email: string | null };
</script>

<script lang="ts">
	import EllipsisIcon from '@lucide/svelte/icons/ellipsis';
	import LinkIcon from '@lucide/svelte/icons/link';

	import {
		createHouseholdInvite,
		removeHouseholdMember,
		revokeHouseholdInvite,
		updateHouseholdMemberRole,
		type CreatedHouseholdInvite
	} from '$lib/client/household-administration.js';
	import type { MaalDatabase } from '$lib/client/local/database.js';
	import type { HouseholdInviteRecord } from '$lib/client/local/records.js';
	import DeleteConfirmDialog from '$lib/components/delete-confirm-dialog.svelte';
	import ProfileAvatar from '$lib/components/profile-avatar.svelte';
	import SettingsGroup from '$lib/components/settings-group.svelte';
	import { Button } from '$lib/components/ui/button/index.js';
	import * as Dialog from '$lib/components/ui/dialog/index.js';
	import * as DropdownMenu from '$lib/components/ui/dropdown-menu/index.js';
	import { Input } from '$lib/components/ui/input/index.js';
	import * as NativeSelect from '$lib/components/ui/native-select/index.js';
	import * as Select from '$lib/components/ui/select/index.js';
	import type { Household, HouseholdRole, Profile } from '$lib/domain/household/contracts.js';
	import { inviteExpiryDays } from '$lib/domain/household/settings-parsing.js';
	import * as m from '$lib/paraglide/messages.js';
	import { getLocale } from '$lib/paraglide/runtime.js';

	/** Who is in the household, and the links that let someone else in. */
	let {
		database,
		household,
		profile,
		members,
		invites,
		canManage
	}: {
		database: MaalDatabase;
		household: Household;
		profile: Profile;
		members: readonly MemberView[];
		invites: readonly HouseholdInviteRecord[];
		canManage: boolean;
	} = $props();

	let error = $state<string | null>(null);
	let pending = $state(false);
	let inviteOpen = $state(false);
	let inviteRole = $state<HouseholdRole>('member');
	let inviteExpiresInDays = $state<'1' | '7' | '30'>('7');
	let inviteMaxUses = $state('');
	let createdInvite = $state<CreatedHouseholdInvite | null>(null);
	let inviteCopied = $state(false);
	let removeMemberOpen = $state(false);
	let memberToRemove = $state<MemberView | null>(null);

	const canInvite = $derived(canManage && !household.localOnly);
	const roleOptions = [
		{ value: 'admin', label: m.household_role_manager() },
		{ value: 'member', label: m.household_role_adult() },
		{ value: 'child', label: m.household_role_child() }
	] as const;
	const roleLabel = (role: string): string =>
		roleOptions.find((option) => option.value === role)?.label ?? role;
	const isSelf = (member: MemberView): boolean => member.workosUserId === profile.workosUserId;
	const canChange = (member: MemberView): boolean =>
		canInvite && !member.directoryManaged && !isSelf(member);

	const inviteExpiryOptions = inviteExpiryDays.map((days) => ({
		value: String(days) as '1' | '7' | '30',
		label: m.household_invite_expiry_option({
			days: String(days),
			unit: days === 1 ? m.household_day() : m.household_days()
		})
	}));
	const dateFormat = new Intl.DateTimeFormat(getLocale(), { day: 'numeric', month: 'long' });
	const inviteFacts = (invite: HouseholdInviteRecord): string =>
		[
			invite.maxUses === null
				? m.household_invite_uses_count({ count: invite.usesCount })
				: m.household_invite_uses_limit({ count: invite.usesCount, max: invite.maxUses }),
			invite.revokedAt
				? m.household_revoked()
				: m.household_invite_until({ date: dateFormat.format(new Date(invite.expiresAt)) })
		].join(' · ');

	const run = async (action: () => Promise<unknown>, failure: () => string) => {
		pending = true;
		error = null;
		try {
			await action();
		} catch {
			error = failure();
		} finally {
			pending = false;
		}
	};

	const createInvite = () =>
		run(async () => {
			createdInvite = await createHouseholdInvite(database, profile.profileId, {
				householdId: household.householdId,
				roleSlug: inviteRole,
				expiresInDays: Number(inviteExpiresInDays) as 1 | 7 | 30,
				maxUses: inviteMaxUses ? Number(inviteMaxUses) : null
			});
		}, m.household_could_not_create_invite_link);

	const copyInvite = () =>
		run(async () => {
			if (!createdInvite) return;
			await navigator.clipboard.writeText(`${location.origin}/invite/${createdInvite.code}`);
			inviteCopied = true;
		}, m.household_invite_url_copy_failed);

	const changeRole = (member: MemberView, roleSlug: HouseholdRole) =>
		run(
			() =>
				updateHouseholdMemberRole(database, profile.profileId, {
					householdId: household.householdId,
					membershipId: member.membershipId,
					roleSlug
				}),
			m.household_could_not_update_member_role
		);

	const removeMember = () =>
		run(async () => {
			if (!memberToRemove) return;
			await removeHouseholdMember(
				database,
				profile.profileId,
				household.householdId,
				memberToRemove.membershipId
			);
			removeMemberOpen = false;
		}, m.household_could_not_remove_member);

	const revokeInvite = (inviteId: string) =>
		run(
			() => revokeHouseholdInvite(database, profile.profileId, household.householdId, inviteId),
			m.household_could_not_revoke_invite
		);
</script>

<SettingsGroup title={m.household_members()}>
	<ul class="grid gap-1">
		{#each members as member (member.membershipId)}
			<li class="flex min-h-14 min-w-0 items-center gap-3">
				<ProfileAvatar name={member.name} />
				<div class="min-w-0 flex-1 leading-snug">
					<p class="truncate font-medium">
						{member.name}
						{#if isSelf(member)}
							<span class="font-normal text-muted-foreground">({m.household_you()})</span>
						{/if}
					</p>
					{#if member.email}
						<p class="truncate text-sm text-muted-foreground">{member.email}</p>
					{/if}
				</div>
				{#if canChange(member)}
					<NativeSelect.Root
						size="sm"
						aria-label={`Role for ${member.name}`}
						value={member.roleSlug}
						onchange={(event) =>
							void changeRole(member, event.currentTarget.value as HouseholdRole)}
					>
						{#each roleOptions as role (role.value)}
							<NativeSelect.Option value={role.value}>{role.label}</NativeSelect.Option>
						{/each}
					</NativeSelect.Root>
					<DropdownMenu.Root>
						<DropdownMenu.Trigger>
							{#snippet child({ props })}
								<Button
									{...props}
									variant="ghost"
									size="icon-sm"
									class="text-muted-foreground"
									aria-label={`Actions for ${member.name}`}
								>
									<EllipsisIcon />
								</Button>
							{/snippet}
						</DropdownMenu.Trigger>
						<DropdownMenu.Content align="end">
							<DropdownMenu.Item
								variant="destructive"
								onclick={() => {
									error = null;
									memberToRemove = member;
									removeMemberOpen = true;
								}}>{m.menu_remove()}</DropdownMenu.Item
							>
						</DropdownMenu.Content>
					</DropdownMenu.Root>
				{:else}
					<p class="shrink-0 text-right text-sm leading-snug text-muted-foreground">
						{roleLabel(member.roleSlug)}
						{#if member.directoryManaged}<br />{m.household_managed_elsewhere()}{/if}
					</p>
				{/if}
			</li>
		{/each}
		{#each invites as invite (invite.id)}
			<li class="flex min-h-14 min-w-0 items-center gap-3">
				<span
					class="grid size-10 shrink-0 place-items-center rounded-full border-2 border-dashed border-border text-muted-foreground"
				>
					<LinkIcon class="size-4" />
				</span>
				<div class="min-w-0 flex-1 leading-snug">
					<p class={['truncate font-medium', invite.revokedAt && 'text-muted-foreground']}>
						{m.household_invite()} · {roleLabel(invite.roleSlug)}
					</p>
					<p class="truncate text-sm text-muted-foreground">{inviteFacts(invite)}</p>
				</div>
				{#if canManage && !invite.revokedAt}
					<Button
						variant="ghost"
						size="sm"
						disabled={pending}
						onclick={() => void revokeInvite(invite.id)}>{m.household_revoke()}</Button
					>
				{/if}
			</li>
		{/each}
	</ul>
	{#if error && !inviteOpen && !removeMemberOpen}
		<p role="alert" class="text-sm text-destructive">{error}</p>
	{/if}
	{#if canInvite}
		<Button
			variant="secondary"
			class="justify-self-start"
			onclick={() => {
				error = null;
				createdInvite = null;
				inviteCopied = false;
				inviteOpen = true;
			}}>{m.household_invite_people()}</Button
		>
	{/if}
</SettingsGroup>

<Dialog.Root bind:open={inviteOpen}>
	<Dialog.Content>
		<Dialog.Header>
			<Dialog.Title>{m.household_invite_people_to({ name: household.name })}</Dialog.Title>
			{#if createdInvite}
				<Dialog.Description>Share this code now. Maal will not store it.</Dialog.Description>
			{/if}
		</Dialog.Header>
		{#if createdInvite}
			<p
				class="rounded-control bg-field px-4 py-5 text-center font-mono text-xl font-semibold tracking-[0.15em] break-all"
			>
				{createdInvite.code}
			</p>
			<Button onclick={() => void copyInvite()}>
				{inviteCopied ? m.household_invite_copied() : m.household_copy_url()}
			</Button>
			<p class="sr-only" role="status">
				{inviteCopied ? m.household_invite_url_copied() : ''}
			</p>
		{:else}
			<form
				class="grid gap-4"
				onsubmit={(event) => {
					event.preventDefault();
					void createInvite();
				}}
			>
				<label class="grid gap-1.5 text-sm font-semibold">
					{m.household_role()}
					<Select.Root type="single" bind:value={inviteRole}>
						<Select.Trigger>{roleLabel(inviteRole)}</Select.Trigger>
						<Select.Content aria-label={m.household_role()}>
							{#each roleOptions as role (role.value)}
								<Select.Item value={role.value}>{role.label}</Select.Item>
							{/each}
						</Select.Content>
					</Select.Root>
				</label>
				<div class="grid grid-cols-2 gap-3">
					<label class="grid content-end gap-1.5 text-sm font-semibold">
						{m.household_max_uses()}
						<Input
							type="number"
							min="1"
							max="100"
							placeholder={m.household_unlimited()}
							bind:value={inviteMaxUses}
						/>
					</label>
					<label class="grid content-end gap-1.5 text-sm font-semibold">
						{m.household_expires()}
						<Select.Root type="single" bind:value={inviteExpiresInDays}>
							<Select.Trigger>
								{inviteExpiryOptions.find(({ value }) => value === inviteExpiresInDays)?.label}
							</Select.Trigger>
							<Select.Content aria-label={m.household_expires()}>
								{#each inviteExpiryOptions as option (option.value)}
									<Select.Item value={option.value}>{option.label}</Select.Item>
								{/each}
							</Select.Content>
						</Select.Root>
					</label>
				</div>
				<Dialog.Footer>
					<Button variant="ghost" onclick={() => (inviteOpen = false)}>{m.settings_cancel()}</Button
					>
					<Button type="submit" disabled={pending}>{m.household_create_invite_link()}</Button>
				</Dialog.Footer>
			</form>
		{/if}
		{#if error}<p role="alert" class="text-sm text-destructive">{error}</p>{/if}
	</Dialog.Content>
</Dialog.Root>

<DeleteConfirmDialog
	bind:open={removeMemberOpen}
	title={m.household_remove_member()}
	description={m.household_remove_member_description({
		name: memberToRemove?.name ?? m.household_this_member()
	})}
	confirmLabel={m.settings_remove()}
	busy={pending}
	{error}
	onconfirm={removeMember}
/>
