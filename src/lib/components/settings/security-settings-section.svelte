<script lang="ts">
	import type { AuthSlotRecord } from '$lib/client/local/records.js';
	import type { Profile } from '$lib/domain/household/contracts.js';
	import { intoView } from '$lib/components/into-view.js';
	import ProfileAvatar from '$lib/components/profile-avatar.svelte';
	import SettingsGroup from '$lib/components/settings-group.svelte';
	import { Button } from '$lib/components/ui/button/index.js';
	import { Input } from '$lib/components/ui/input/index.js';
	import * as m from '$lib/paraglide/messages.js';
	import { getLocale } from '$lib/paraglide/runtime.js';

	let {
		profile,
		slot,
		pin = $bindable(''),
		currentPin = $bindable(''),
		busy,
		message,
		error,
		reauthHref,
		onsavepin,
		onremovepin,
		onlock
	}: {
		profile: Profile;
		slot: AuthSlotRecord | null;
		pin: string;
		currentPin: string;
		busy: boolean;
		message: string | null;
		error: string | null;
		reauthHref: string | null;
		onsavepin: () => void | Promise<void>;
		onremovepin: () => void | Promise<void>;
		onlock: () => void | Promise<void>;
	} = $props();

	const hasPin = $derived(profile.lockPolicy === 'pin');
	const sessionLabel = $derived(
		profile.authState === 'authenticated'
			? m.settings_signed_in()
			: profile.authState === 'signedOut'
				? m.settings_signed_out()
				: m.settings_session_ended()
	);
	const lastChecked = $derived(
		slot?.lastVerifiedAt
			? new Intl.DateTimeFormat(getLocale(), { dateStyle: 'medium', timeStyle: 'short' }).format(
					new Date(slot.lastVerifiedAt)
				)
			: null
	);
</script>

{#snippet pinField(
	label: string,
	autocomplete: 'current-password' | 'new-password',
	value: string,
	onvalue: (value: string) => void
)}
	<label class="grid min-w-0 content-end gap-1.5 text-sm font-semibold">
		{label}
		<Input
			type="password"
			inputmode="numeric"
			pattern="[0-9][0-9][0-9][0-9][0-9]?[0-9]?[0-9]?[0-9]?"
			maxlength={8}
			placeholder={m.settings_pin_rule()}
			{autocomplete}
			bind:value={() => value, onvalue}
		/>
	</label>
{/snippet}

<SettingsGroup title={m.settings_sign_in()}>
	<div class="flex flex-wrap items-center gap-x-3 gap-y-3">
		<ProfileAvatar name={profile.displayName} src={profile.profilePictureUrl} />
		<div class="min-w-0 flex-1 basis-40 leading-snug">
			<p class="font-medium">{sessionLabel}</p>
			{#if lastChecked}
				<p class="text-sm text-muted-foreground">
					{m.settings_last_checked({ date: lastChecked })}
				</p>
			{/if}
		</div>
		{#if reauthHref}
			<Button href={reauthHref}>{m.settings_sign_in_again()}</Button>
		{/if}
	</div>
</SettingsGroup>

<SettingsGroup title={m.settings_pin()}>
	<p class="max-w-prose text-pretty text-muted-foreground">{m.settings_pin_explained()}</p>
	<form
		class="grid gap-4"
		onsubmit={(event) => {
			event.preventDefault();
			void onsavepin();
		}}
	>
		<div class="grid gap-3 sm:grid-cols-2">
			{#if hasPin}
				{@render pinField(m.settings_current_pin(), 'current-password', currentPin, (value) => {
					currentPin = value;
				})}
			{/if}
			{@render pinField(m.settings_new_pin(), 'new-password', pin, (value) => {
				pin = value;
			})}
		</div>
		{#if message}<p class="text-sm text-muted-foreground" role="status">{message}</p>{/if}
		{#if error}
			<p class="text-sm text-destructive" role="alert" {@attach intoView}>{error}</p>
		{/if}
		<div class="flex flex-wrap gap-2">
			<Button type="submit" disabled={busy || pin.length < 4}>
				{busy ? m.settings_saving() : hasPin ? m.settings_change_pin() : m.settings_set_pin()}
			</Button>
			{#if hasPin}
				<Button variant="secondary" disabled={busy} onclick={() => onremovepin()}>
					{m.settings_remove_pin()}
				</Button>
				<Button variant="secondary" disabled={busy} onclick={() => onlock()}>
					{m.settings_lock_now()}
				</Button>
			{/if}
		</div>
	</form>
</SettingsGroup>
