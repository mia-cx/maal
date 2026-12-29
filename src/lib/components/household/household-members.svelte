<script lang="ts" module>
	import type { Membership } from '$lib/domain/household/contracts.js';

	export type MemberView = Membership & { name: string; email: string | null };
</script>

<script lang="ts">
	import { tick } from 'svelte';
	import EllipsisIcon from '@lucide/svelte/icons/ellipsis';
	import LinkIcon from '@lucide/svelte/icons/link';

	import {
		createHouseholdInvite,
		removeHouseholdMember,
		revokeHouseholdInvite,
		updateHouseholdMemberRole,
		type CreatedHouseholdInvite
	} from '$lib/client/household-administration.js';
	import type { HouseholdPlan } from '$lib/client/household-plan.js';
	import type { MaalDatabase } from '$lib/client/local/database.js';
	import type { HouseholdInviteRecord } from '$lib/client/local/records.js';
	import { arriveHere } from '$lib/components/arrive-here.js';
	import LockedSetting from '$lib/components/billing/locked-setting.svelte';
	import DeleteConfirmDialog from '$lib/components/delete-confirm-dialog.svelte';
	import { intoView } from '$lib/components/into-view.js';
	import { keepsHeight } from '$lib/components/keeps-height.js';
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
		plan,
		members,
		invites,
		canManage
	}: {
		database: MaalDatabase;
		household: Household;
		profile: Profile;
		plan: HouseholdPlan | null;
		members: readonly MemberView[];
		invites: readonly HouseholdInviteRecord[];
		canManage: boolean;
	} = $props();

	/** What went wrong in the open dialog. */
	let error = $state<string | null>(null);
	/** What went wrong in the list, and at whose row. It stays until the next change to a row. */
	let rowError = $state<{ id: string; text: string } | null>(null);
	/** A role that is being saved. Until then, and after a failure, the list shows the saved one. */
	let newRole = $state<{ id: string; roleSlug: HouseholdRole } | null>(null);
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
	const isExpired = (invite: HouseholdInviteRecord): boolean =>
		new Date(invite.expiresAt) <= new Date();
	/** Nobody can use it anymore. */
	const isOver = (invite: HouseholdInviteRecord): boolean =>
		Boolean(invite.revokedAt) || isExpired(invite);
	const inviteFacts = (invite: HouseholdInviteRecord): string =>
		[
			invite.maxUses === null
				? m.household_invite_uses_count({ count: invite.usesCount })
				: m.household_invite_uses_limit({ count: invite.usesCount, max: invite.maxUses }),
			invite.revokedAt
				? m.household_revoked()
				: isExpired(invite)
					? m.household_invite_expired()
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

	const runInRow = async (id: string, action: () => Promise<unknown>, failure: () => string) => {
		pending = true;
		rowError = null;
		try {
			await action();
		} catch {
			rowError = { id, text: failure() };
		} finally {
			pending = false;
		}
	};

	const changeRole = async (member: MemberView, roleSlug: HouseholdRole) => {
		const id = member.membershipId;
		const field = document.activeElement;
		newRole = { id, roleSlug };
		await runInRow(
			id,
			() =>
				updateHouseholdMemberRole(database, profile.profileId, {
					householdId: household.householdId,
					membershipId: id,
					roleSlug
				}),
			m.household_could_not_update_member_role
		);
		newRole = null;
		// The field was off while it saved, which takes the focus away.
		await tick();
		if (field instanceof HTMLElement && document.activeElement === document.body) field.focus();
	};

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
		runInRow(
			inviteId,
			() => revokeHouseholdInvite(database, profile.profileId, household.householdId, inviteId),
			m.household_could_not_revoke_invite
		);
</script>

{#snippet problemAt(id: string)}
	{#if rowError?.id === id}
		<p role="alert" class="basis-full pb-2 text-sm text-destructive" {@attach intoView}>
			{rowError.text}
		</p>
	{/if}
{/snippet}

<SettingsGroup title={m.household_members()}>
	<!-- With large text, what someone can do goes below who it is about. -->
	<ul class="grid grid-cols-1 gap-1">
		{#each members as member (member.membershipId)}
			<li class="flex min-h-14 flex-wrap items-center gap-x-3">
				<div class="flex min-w-0 flex-[1_1_11rem] items-center gap-3 py-1">
					<ProfileAvatar name={member.name} />
					<div class="min-w-0 flex-1 leading-snug wrap-anywhere">
						<p class="font-medium">
							{member.name}
							{#if isSelf(member)}
								<span class="font-normal text-muted-foreground">({m.household_you()})</span>
							{/if}
						</p>
						{#if member.email}
							<p class="text-sm text-muted-foreground">{member.email}</p>
						{/if}
					</div>
				</div>
				{#if canChange(member)}
					<div class="ml-auto flex items-center gap-3">
						<NativeSelect.Root
							size="sm"
							aria-label={m.household_role_for({ name: member.name })}
							disabled={pending}
							bind:value={
								() => (newRole?.id === member.membershipId ? newRole.roleSlug : member.roleSlug),
								(roleSlug) => void changeRole(member, roleSlug as HouseholdRole)
							}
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
										aria-label={m.app_actions_for({ name: member.name })}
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
					</div>
				{:else}
					<p class="ml-auto text-right text-sm leading-snug text-muted-foreground">
						{roleLabel(member.roleSlug)}
						{#if member.directoryManaged}<br />{m.household_managed_elsewhere()}{/if}
					</p>
				{/if}
				{@render problemAt(member.membershipId)}
			</li>
		{/each}
		{#each invites as invite (invite.id)}
			<li class="flex min-h-14 flex-wrap items-center gap-x-3">
				<div class="flex min-w-0 flex-[1_1_11rem] items-center gap-3 py-1">
					<span
						class="grid size-10 shrink-0 place-items-center rounded-full border-2 border-dashed border-border text-muted-foreground"
					>
						<LinkIcon class="size-4" />
					</span>
					<div class="min-w-0 flex-1 leading-snug wrap-anywhere">
						<p class={['font-medium', isOver(invite) && 'text-muted-foreground']}>
							{m.household_invite()} · {roleLabel(invite.roleSlug)}
						</p>
						<p class="text-sm text-muted-foreground">{inviteFacts(invite)}</p>
					</div>
				</div>
				{#if canManage && !isOver(invite)}
					<Button
						variant="ghost"
						size="sm"
						class="ml-auto"
						disabled={pending}
						onclick={() => void revokeInvite(invite.id)}>{m.household_revoke()}</Button
					>
				{/if}
				{@render problemAt(invite.id)}
			</li>
		{/each}
	</ul>
	{#if canInvite}
		<div id="invites" {@attach keepsHeight} {@attach arriveHere}>
			<!-- A plan for this person alone is not enough: whoever joined would see an empty household. -->
			<LockedSetting
				label={m.household_invite_people()}
				locked={plan !== null && !plan.hasPlan}
				{plan}
				from="invites"
				small
			>
				<!-- With less room, the words about the plan stand below the button instead of on it. -->
				<div class="min-h-24 @min-[36rem]/group:min-h-11">
					<Button
						variant="secondary"
						onclick={() => {
							error = null;
							createdInvite = null;
							inviteCopied = false;
							inviteOpen = true;
						}}>{m.household_invite_people()}</Button
					>
				</div>
			</LockedSetting>
		</div>
	{/if}
</SettingsGroup>

<Dialog.Root bind:open={inviteOpen}>
	<Dialog.Content>
		<Dialog.Header>
			<Dialog.Title>{m.household_invite_people_to({ name: household.name })}</Dialog.Title>
			{#if createdInvite}
				<Dialog.Description>{m.household_share_code_now()}</Dialog.Description>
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
				<div class="grid grid-cols-[repeat(auto-fit,minmax(min(8rem,100%),1fr))] gap-3">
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
		{#if error}
			<p role="alert" class="text-sm text-destructive" {@attach intoView}>{error}</p>
		{/if}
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
