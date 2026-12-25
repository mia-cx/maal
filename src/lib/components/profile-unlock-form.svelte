<script lang="ts">
	import { createAuthSlotId } from '$lib/auth-slots/contracts.js';
	import type { MaalDatabase } from '$lib/client/local/database.js';
	import {
		ProfilePinInvalid,
		ProfilePinRequired,
		requestProfilePinReset,
		switchActiveProfile
	} from '$lib/client/local/profiles.js';
	import type { AuthSlotRecord } from '$lib/client/local/records.js';
	import type { Profile } from '$lib/domain/household/contracts.js';
	import { Button } from '$lib/components/ui/button/index.js';
	import { Input } from '$lib/components/ui/input/index.js';
	import * as m from '$lib/paraglide/messages.js';

	/** PIN entry for a locked profile, with the online "Forgot PIN?" sign-in that clears the PIN. */
	let {
		database,
		profile,
		slot,
		onopen
	}: {
		database: MaalDatabase;
		profile: Profile;
		slot: AuthSlotRecord | null;
		onopen?: () => void;
	} = $props();

	let pin = $state('');
	let message = $state('');
	let pending = $state(false);

	// Sign-out drops the slot's identity binding, so a signed-out profile signs in on a fresh slot.
	// The projection matches it to this profile by WorkOS user either way.
	const signInHref = $derived(
		slot && slot.sessionState !== 'revoked'
			? `/api/auth-slots/${slot.authSlotId}/authorize?purpose=reauthenticate&returnTo=${encodeURIComponent('/plan')}`
			: `/api/auth-slots/${createAuthSlotId()}/authorize?purpose=add-profile&returnTo=${encodeURIComponent('/plan')}`
	);

	const open = async () => {
		pending = true;
		message = '';
		try {
			await switchActiveProfile(database, profile.profileId, pin);
			pin = '';
			onopen?.();
		} catch (cause) {
			message =
				cause instanceof ProfilePinInvalid || cause instanceof ProfilePinRequired
					? m.profile_pin_wrong()
					: m.app_profile_could_not_open();
		} finally {
			pending = false;
		}
	};

	const forgotPin = async () => {
		const nonce = await requestProfilePinReset(database, profile.profileId);
		window.location.assign(`${signInHref}&pinResetNonce=${nonce}`);
	};
</script>

<form
	class="grid gap-2"
	onsubmit={(event) => {
		event.preventDefault();
		void open();
	}}
>
	<Input
		class="text-center text-xl tracking-[0.3em] placeholder:text-base placeholder:tracking-normal"
		placeholder={m.settings_pin()}
		aria-invalid={message ? true : undefined}
		type="password"
		inputmode="numeric"
		pattern="[0-9][0-9][0-9][0-9][0-9]?[0-9]?[0-9]?[0-9]?"
		maxlength={8}
		bind:value={pin}
		autocomplete="off"
		autofocus
		aria-label={m.profile_pin()}
	/>
	{#if message}<p class="text-center text-sm text-destructive" role="alert">{message}</p>{/if}
	<Button type="submit" disabled={pending}>{m.profile_open_this()}</Button>
	<Button variant="ghost" onclick={() => void forgotPin()}>{m.profile_forgot_pin()}</Button>
</form>
