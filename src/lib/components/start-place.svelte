<script lang="ts">
	import { resolve } from '$app/paths';
	import { liveQuery } from 'dexie';

	import type { MaalDatabase } from '$lib/client/local/database.js';
	import { readActiveProfile } from '$lib/client/local/profiles.js';
	import EmptyPlace from '$lib/components/empty-place.svelte';
	import SignInPlace from '$lib/components/sign-in-place.svelte';
	import { Button } from '$lib/components/ui/button/index.js';
	import * as m from '$lib/paraglide/messages.js';

	/** Stands in for a screen that needs a household: sign in first, then set one up. */
	let { database, signInTitle }: { database: MaalDatabase; signInTitle: string } = $props();

	/** `undefined` until the first read, so neither step flashes by. */
	let hasProfile = $state<boolean>();

	$effect(() => {
		const opened = database;
		const subscription = liveQuery(() => readActiveProfile(opened)).subscribe(
			(profile) => (hasProfile = Boolean(profile))
		);
		return () => subscription.unsubscribe();
	});
</script>

{#if hasProfile === false}
	<SignInPlace title={signInTitle} {database} />
{:else if hasProfile}
	<EmptyPlace title={m.household_set_up_your_household()}>
		<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- the route path is resolved before its query string is appended -->
		<Button href={`${resolve('/household')}?create=1`}>{m.household_create()}</Button>
	</EmptyPlace>
{/if}
