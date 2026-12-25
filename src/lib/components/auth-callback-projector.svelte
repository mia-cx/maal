<script lang="ts">
	import { liveQuery } from 'dexie';
	import { onMount } from 'svelte';

	import { AuthSlotCapacityExceeded } from '$lib/auth-slots/contracts.js';
	import {
		projectAuthCallback,
		refreshActiveProfileSlot,
		takeAuthCallbackMarker
	} from '$lib/client/auth-slot-projection.js';
	import { getBrowserDatabase } from '$lib/client/local/browser.js';
	import { readActiveProfile, readLockedActiveProfile } from '$lib/client/local/profiles.js';

	import NoticeCard from '$lib/components/notice-card.svelte';
	import { Button } from '$lib/components/ui/button/index.js';
	import * as m from '$lib/paraglide/messages.js';

	let message = $state<string | null>(null);

	onMount(() => {
		const marker = takeAuthCallbackMarker(new URL(window.location.href), (url) =>
			window.history.replaceState(window.history.state, '', url)
		);
		const options = {
			locale: navigator.language,
			timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || null
		};
		const database = getBrowserDatabase();
		/** The open profile whose slot was already read, so a sign-in is not followed by a second read. */
		let lastRead: string | null = null;

		const callback = marker
			? database
					.then((db) => projectAuthCallback(db, marker, options))
					.then((outcome) => {
						if (outcome.state === 'reauthRequired') {
							message = 'This profile needs to sign in again. Your local data is still available.';
						} else if (outcome.state === 'stale') {
							message = 'Maal could not verify this profile. Your local data is still available.';
						}
					})
					.catch((cause) => {
						message =
							cause instanceof AuthSlotCapacityExceeded
								? 'Eight profiles are already signed in on this device. Sign out of one, then add this profile again.'
								: 'Maal could not finish this sign-in. Your local data is still available.';
					})
					.then(async () => {
						const slot = await (await database).authSlots.get(marker.authSlotId);
						lastRead = slot?.profileId ?? null;
					})
			: Promise.resolve();

		// Each time a profile opens (launch, switch or PIN), re-read its slot in the background so
		// household, role and plan changes made elsewhere reach this device. Offline is a no-op.
		let opened: string | null = null;
		let subscription: { unsubscribe(): void } | undefined;
		let destroyed = false;
		void database.then((db) => {
			if (destroyed) return;
			subscription = liveQuery(async () =>
				(await readLockedActiveProfile(db))
					? null
					: ((await readActiveProfile(db))?.profileId ?? null)
			).subscribe((profileId) => {
				if (profileId === opened) return;
				opened = profileId;
				if (profileId === null) {
					lastRead = null;
					return;
				}
				const refresh = async () => {
					await callback;
					if (profileId !== opened || profileId === lastRead) return;
					lastRead = profileId;
					await refreshActiveProfileSlot(db, options);
				};
				void refresh().catch(() => undefined);
			});
		});
		return () => {
			destroyed = true;
			subscription?.unsubscribe();
		};
	});
</script>

{#if message}
	<NoticeCard title={message} role="alert">
		{#snippet actions()}
			<Button variant="secondary" size="sm" onclick={() => (message = null)}
				>{m.notice_dismiss()}</Button
			>
		{/snippet}
	</NoticeCard>
{/if}
