<script lang="ts">
	import { resolve } from '$app/paths';
	import { Button } from '$lib/components/ui/button/index.js';
	import * as m from '$lib/paraglide/messages.js';

	/** Why a household that exists only on this device can't have a plan, and the way to one that can. */
	let {
		householdName,
		signInHref
	}: {
		householdName: string;
		/** Where to sign in first, for someone whose session ended. It comes back to the new household. */
		signInHref: string | null;
	} = $props();
</script>

<p class="max-w-prose text-base text-pretty wrap-anywhere">
	{m.billing_only_on_device({ householdName })}
</p>
<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- the route path is resolved before its query string is appended -->
<Button
	variant="secondary"
	class="justify-self-start"
	href={signInHref ?? `${resolve('/onboarding')}?new=1`}
>
	{m.app_new_household()}
</Button>
