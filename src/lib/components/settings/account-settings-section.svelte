<script lang="ts">
	import PlusIcon from '@lucide/svelte/icons/plus';

	import type { Profile } from '$lib/domain/household/contracts.js';
	import ProfileAvatar from '$lib/components/profile-avatar.svelte';
	import SettingsGroup from '$lib/components/settings-group.svelte';
	import { Button } from '$lib/components/ui/button/index.js';
	import * as m from '$lib/paraglide/messages.js';

	let {
		profiles,
		activeProfileId,
		busyProfileId,
		error,
		addProfileHref,
		onswitch
	}: {
		profiles: readonly Profile[];
		activeProfileId: string | null;
		busyProfileId: string | null;
		error: string | null;
		addProfileHref: string;
		onswitch: (profile: Profile) => void | Promise<void>;
	} = $props();
</script>

<SettingsGroup title={m.settings_profiles_on_this_device()}>
	<ul class="grid gap-1">
		{#each profiles as profile (profile.profileId)}
			<li class="flex min-h-14 min-w-0 items-center gap-3">
				<ProfileAvatar name={profile.displayName} src={profile.profilePictureUrl} />
				<div class="min-w-0 flex-1 leading-snug">
					<p class="truncate font-medium">{profile.displayName}</p>
					<p class="truncate text-sm text-muted-foreground">
						{profile.email ?? 'Offline profile'}
					</p>
				</div>
				{#if profile.profileId === activeProfileId}
					<span class="text-sm text-muted-foreground">{m.settings_profile_current()}</span>
				{:else}
					<Button
						variant="secondary"
						size="sm"
						disabled={busyProfileId !== null}
						onclick={() => onswitch(profile)}
					>
						{busyProfileId === profile.profileId ? m.settings_switching() : m.settings_switch()}
					</Button>
				{/if}
			</li>
		{/each}
	</ul>
	{#if error}<p class="text-sm text-destructive" role="alert">{error}</p>{/if}
	<Button variant="secondary" class="justify-self-start" href={addProfileHref}>
		<PlusIcon />
		{m.settings_add_profile()}
	</Button>
</SettingsGroup>
