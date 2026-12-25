<script lang="ts">
	import { page } from '$app/state';
	import * as m from '$lib/paraglide/messages';

	// 409 means the first answer counted, so the agent may well be connected.
	const heading = $derived(page.status === 409 ? m.connect_already_answered() : m.connect_failed());
</script>

<svelte:head><title>{heading} · Maal</title></svelte:head>

<h1 class="text-2xl font-semibold tracking-tight text-balance">{heading}</h1>
<p class="text-sm text-pretty wrap-anywhere">{page.error?.message}</p>
