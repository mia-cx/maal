<script lang="ts">
	import { liveQuery } from 'dexie';
	import { onMount } from 'svelte';
	import LockKeyholeIcon from '@lucide/svelte/icons/lock-keyhole';

	import type { MaalDatabase } from '$lib/client/local/database.js';
	import { profileLockKey, switchActiveProfile } from '$lib/client/local/profiles.js';
	import { removeLocalProfileFromDevice } from '$lib/client/profile-sessions.js';
	import type { AuthSlotRecord } from '$lib/client/local/records.js';
	import type { Profile } from '$lib/domain/household/contracts.js';
	import DeleteConfirmDialog from '$lib/components/delete-confirm-dialog.svelte';
	import ProfileAvatar from '$lib/components/profile-avatar.svelte';
	import ProfileUnlockForm from '$lib/components/profile-unlock-form.svelte';
	import { Button } from '$lib/components/ui/button/index.js';
	import * as m from '$lib/paraglide/messages.js';

	type ProfileView = { profile: Profile; slot: AuthSlotRecord | null; locked: boolean };

	/** Replaces the app shell while the active profile is locked. Sync keeps running underneath. */
	let { database, profile }: { database: MaalDatabase; profile: Profile } = $props();

	let views = $state<ProfileView[]>([]);
	let targetId = $state<string | null>(null);
	/** The other profile that was pressed but could not be opened. */
	let notOpenedId = $state<string | null>(null);
	let removeProfile = $state<ProfileView | null>(null);
	let removeOpen = $state(false);
	let pending = $state(false);
	let message = $state('');

	const targetProfileId = $derived(targetId ?? profile.profileId);
	const target = $derived(views.find((view) => view.profile.profileId === targetProfileId));
	const others = $derived(views.filter((view) => view.profile.profileId !== targetProfileId));

	onMount(() => {
		const subscription = liveQuery(async () => {
			const [profiles, slots, locks] = await Promise.all([
				database.profiles.orderBy('lastUsedAt').reverse().toArray(),
				database.authSlots.toArray(),
				database.uiState.filter(({ key }) => key.startsWith('profileLock:')).toArray()
			]);
			const slotsByProfile = new Map(slots.map((slot) => [slot.profileId, slot]));
			const lockedKeys = new Set(locks.filter(({ value }) => value === true).map(({ key }) => key));
			return profiles.map((candidate) => ({
				profile: candidate,
				slot: slotsByProfile.get(candidate.profileId) ?? null,
				locked: lockedKeys.has(profileLockKey(candidate.profileId))
			}));
		}).subscribe((next) => {
			views = next;
		});
		return () => subscription.unsubscribe();
	});

	const choose = async (view: ProfileView) => {
		notOpenedId = null;
		if (view.locked) {
			targetId = view.profile.profileId;
			return;
		}
		try {
			await switchActiveProfile(database, view.profile.profileId);
		} catch {
			notOpenedId = view.profile.profileId;
		}
	};

	const confirmRemoval = async () => {
		if (!removeProfile) return;
		pending = true;
		message = '';
		try {
			await removeLocalProfileFromDevice(database, removeProfile.profile.profileId);
			targetId = null;
			removeOpen = false;
		} catch {
			message = 'This profile could not be removed. Check the connection and try again.';
		} finally {
			pending = false;
		}
	};
</script>

<DeleteConfirmDialog
	bind:open={removeOpen}
	title={`Remove ${removeProfile?.profile.displayName ?? 'this profile'} from this device?`}
	description="Private recipes, preferences, and unsent work for this profile will be removed. Household data stays when another local member can access it."
	confirmLabel="Remove profile"
	busy={pending}
	error={message || null}
	onconfirm={confirmRemoval}
/>

<main
	class="grid h-above-notice justify-items-center overflow-y-auto bg-background px-6 py-10 text-foreground"
>
	{#if target}
		<div class="my-auto grid w-full max-w-xs gap-7">
			<div class="grid justify-items-center gap-4 text-center">
				<ProfileAvatar
					name={target.profile.displayName}
					src={target.profile.profilePictureUrl}
					size="lg"
				/>
				<h1 class="text-2xl leading-tight tracking-tight text-balance break-words">
					Open {target.profile.displayName}
				</h1>
			</div>
			<div class="grid gap-2">
				{#key target.profile.profileId}
					<ProfileUnlockForm {database} profile={target.profile} slot={target.slot} />
				{/key}
				<Button
					variant="ghost"
					class="text-muted-foreground"
					disabled={pending}
					onclick={() => {
						removeProfile = target ?? null;
						message = '';
						removeOpen = true;
					}}
				>
					Remove from this device
				</Button>
			</div>
			{#if others.length > 0}
				<div class="grid gap-1">
					<h2 class="px-2 pb-1 text-base">Other profiles</h2>
					{#each others as view (view.profile.profileId)}
						<Button
							variant="ghost"
							class="h-13 justify-start gap-3 pl-2 font-medium"
							onclick={() => void choose(view)}
						>
							<ProfileAvatar
								name={view.profile.displayName}
								src={view.profile.profilePictureUrl}
								class="size-9"
							/>
							<span class="min-w-0">{view.profile.displayName}</span>
							{#if view.locked}<LockKeyholeIcon class="ms-auto text-muted-foreground" />{/if}
						</Button>
						{#if notOpenedId === view.profile.profileId}
							<p class="px-2 text-sm text-destructive" role="alert">
								{m.app_profile_could_not_open()}
							</p>
						{/if}
					{/each}
				</div>
			{/if}
		</div>
	{/if}
</main>
