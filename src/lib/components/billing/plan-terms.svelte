<script lang="ts">
	import { resolve } from '$app/paths';
	import * as m from '$lib/paraglide/messages.js';

	// What someone has to be able to read before they order: how it renews, and their rights. The
	// message marks the words of the link with square brackets, which Stripe's page needs too.
	const [before, link, after] = m.billing_terms().split(/[[\]]/);
</script>

<p class="text-sm text-pretty text-muted-foreground">
	{before}<a class="underline underline-offset-4" href={resolve('legal/terms')}>{link}</a>{after}
</p>
