<script lang="ts">
	import { resolve } from '$app/paths';
	import * as m from '$lib/paraglide/messages.js';

	/** What someone has to be able to read before they order: how it renews, and their rights. */
	let { class: className }: { class?: string } = $props();

	/** The message marks the words of the link with square brackets. */
	const [before, link, after] = m.billing_terms().split(/[[\]]/);
</script>

<p class={['max-w-prose text-sm text-pretty text-muted-foreground', className]}>
	{before}<a class="underline underline-offset-4" href={resolve('legal/terms')}>{link}</a>{after}
</p>
