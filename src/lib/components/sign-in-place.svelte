<script lang="ts">
	import { page } from '$app/state';

	import { createAuthSlotId } from '$lib/auth-slots/contracts.js';
	import type { MaalDatabase } from '$lib/client/local/database.js';
	import EmptyPlace from '$lib/components/empty-place.svelte';
	import TestProfile from '$lib/components/test-profile.svelte';
	import { Button } from '$lib/components/ui/button/index.js';
	import * as m from '$lib/paraglide/messages.js';

	/** A screen that needs to know who is there. Signing in comes back to the same address. */
	let {
		title,
		slotId,
		database,
		class: className
	}: {
		/** What signing in is for: "Sign in to plan your meals". */
		title: string;
		/** The session of someone who was signed in before. Without it, a new one starts. */
		slotId?: string | null;
		/** Where a test profile goes, in builds that have them. */
		database?: MaalDatabase;
		class?: string;
	} = $props();

	const newSlotId = createAuthSlotId();
	const href = $derived(
		`/api/auth-slots/${slotId ?? newSlotId}/authorize?purpose=${slotId ? 'reauthenticate' : 'add-profile'}&returnTo=${encodeURIComponent(page.url.pathname + page.url.search)}`
	);
</script>

<EmptyPlace {title} class={className}>
	<Button {href}>{m.app_sign_in()}</Button>
	{#if database && !slotId}<TestProfile {database} as="button" />{/if}
</EmptyPlace>
