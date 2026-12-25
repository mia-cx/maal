<script lang="ts">
	import PlusIcon from '@lucide/svelte/icons/plus';

	import type { Profile } from '$lib/domain/household/contracts.js';
	import { intoView } from '$lib/components/into-view.js';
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
			<li class="flex min-h-14 flex-wrap items-center gap-x-3">
				<div class="flex min-w-0 flex-[1_1_11rem] items-center gap-3 py-1">
					<ProfileAvatar name={profile.displayName} src={profile.profilePictureUrl} />
					<div class="min-w-0 flex-1 leading-snug wrap-anywhere">
						<p class="font-medium">{profile.displayName}</p>
						<p class="text-sm text-muted-foreground">
							{profile.email ?? m.profile_offline()}
						</p>
					</div>
				</div>
				{#if profile.profileId === activeProfileId}
					<span class="ml-auto text-sm text-muted-foreground">{m.settings_profile_current()}</span>
				{:else}
					<Button
						variant="secondary"
						size="sm"
						class="ml-auto"
						disabled={busyProfileId !== null}
						onclick={() => onswitch(profile)}
					>
						{busyProfileId === profile.profileId ? m.settings_switching() : m.settings_switch()}
					</Button>
				{/if}
			</li>
		{/each}
	</ul>
	{#if error}
		<p class="text-sm text-destructive" role="alert" {@attach intoView}>{error}</p>
	{/if}
	<Button variant="secondary" class="justify-self-start" href={addProfileHref}>
		<PlusIcon />
		{m.settings_add_profile()}
	</Button>
</SettingsGroup>
